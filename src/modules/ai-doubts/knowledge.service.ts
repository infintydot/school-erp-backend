import { and, count, countDistinct, desc, eq, gte, inArray } from 'drizzle-orm';
import {
  aiDoubtLogs,
  classes,
  doubtTickets,
  knowledgeChunks,
  knowledgeDocuments,
  staffProfiles,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import { ALERT_STUDENT_THRESHOLD, ALERT_WINDOW_DAYS, KNOWLEDGE_DOC_TYPES, type KnowledgeDocType } from './doubt-rules.js';
import { chunkText } from './knowledge-retrieval.js';
import { estimateTokens } from './ai-provider.js';
import type { AiUsageMeter } from '../ai-usage/ai-usage.meter.js';
import type { AiSettingsService } from './ai-settings.service.js';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
const TEACHER_DOC_TYPES: KnowledgeDocType[] = ['teacher_notes', 'qa_bank', 'marking_scheme'];

export interface CreateKnowledgeDocumentInput {
  subjectId: string;
  classId: string | null;
  chapter: string;
  docType: KnowledgeDocType;
  title: string;
  bodyText: string;
  sourceFileName?: string | null;
}

export interface KnowledgeDocumentView {
  id: string;
  subjectId: string;
  classId: string | null;
  chapter: string;
  docType: KnowledgeDocType;
  title: string;
  status: 'draft' | 'published' | 'archived';
  chunkCount: number;
  sourceFileName: string | null;
  embeddingModel: string | null;
  publishedAt: string | null;
  createdAt: string;
  characterCount: number;
}

export interface SubjectInsights {
  windowDays: number;
  chapters: Array<{ chapter: string; questions: number; students: number; hasTeacherNotes: boolean }>;
  alerts: Array<{ chapter: string; students: number; message: string }>;
  pendingEscalations: number;
}

export interface KnowledgeService {
  listDocuments(tenant: TenantContext, actor: TeachersActor, subjectId: string): Promise<KnowledgeDocumentView[]>;
  createDocument(
    tenant: TenantContext,
    actor: TeachersActor,
    input: CreateKnowledgeDocumentInput,
  ): Promise<KnowledgeDocumentView>;
  extractPdfText(tenant: TenantContext, actor: TeachersActor, pdfBase64: string): Promise<string>;
  publishDocument(tenant: TenantContext, actor: TeachersActor, documentId: string): Promise<KnowledgeDocumentView>;
  archiveDocument(tenant: TenantContext, actor: TeachersActor, documentId: string): Promise<KnowledgeDocumentView>;
  getInsights(tenant: TenantContext, actor: TeachersActor, subjectId: string): Promise<SubjectInsights>;
}

type DocumentRow = typeof knowledgeDocuments.$inferSelect;

function toView(row: DocumentRow): KnowledgeDocumentView {
  return {
    id: row.id,
    subjectId: row.subjectId,
    classId: row.classId,
    chapter: row.chapter,
    docType: row.docType as KnowledgeDocType,
    title: row.title,
    status: row.status as KnowledgeDocumentView['status'],
    chunkCount: row.chunkCount,
    sourceFileName: row.sourceFileName,
    embeddingModel: row.embeddingModel,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    characterCount: row.bodyText.length,
  };
}

/** School admins manage any subject. Subject teachers manage only subjects they are assigned. */
async function assertCanManageSubject(db: TenantDb, actor: TeachersActor, subjectId: string): Promise<void> {
  if (actor.effectiveRoles.includes('SCHOOL_ADMIN')) return;
  const [staff] = await db
    .select({ id: staffProfiles.id })
    .from(staffProfiles)
    .where(eq(staffProfiles.authUserId, actor.userId))
    .limit(1);
  if (!staff) throw new ForbiddenError('Only subject teachers can manage school notes');
  const [assignment] = await db
    .select({ staffId: subjectTeacherAssignments.staffId })
    .from(subjectTeacherAssignments)
    .where(and(eq(subjectTeacherAssignments.staffId, staff.id), eq(subjectTeacherAssignments.subjectId, subjectId)))
    .limit(1);
  if (!assignment) throw new ForbiddenError('You can only manage notes for subjects you teach');
}

async function loadDocument(db: TenantDb, documentId: string): Promise<DocumentRow> {
  const [row] = await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.id, documentId)).limit(1);
  if (!row) throw new NotFoundError('Knowledge document not found');
  return row;
}

export class PgKnowledgeService implements KnowledgeService {
  constructor(
    private readonly ai: AiSettingsService,
    private readonly meter: AiUsageMeter,
  ) {}

  async listDocuments(tenant: TenantContext, actor: TeachersActor, subjectId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const rowsQuery = db
        .select()
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.subjectId, subjectId))
        .orderBy(desc(knowledgeDocuments.createdAt));
      const [, rows] = await Promise.all([assertCanManageSubject(db, actor, subjectId), rowsQuery]);
      return rows.map(toView);
    });
  }

  async createDocument(tenant: TenantContext, actor: TeachersActor, input: CreateKnowledgeDocumentInput) {
    if (!KNOWLEDGE_DOC_TYPES.includes(input.docType)) throw new BadRequestError('Unknown document type');
    if (input.docType === 'syllabus_reference' && !actor.effectiveRoles.includes('SCHOOL_ADMIN')) {
      throw new ForbiddenError('Only the school admin can upload the syllabus reference');
    }
    const body = input.bodyText.trim();
    if (body.length < 20) throw new BadRequestError('The document text is too short to use');

    return withTenantDb(tenant.schemaName, async (db) => {
      await assertCanManageSubject(db, actor, input.subjectId);
      if (input.classId) {
        const [cls] = await db.select({ id: classes.id }).from(classes).where(eq(classes.id, input.classId)).limit(1);
        if (!cls) throw new BadRequestError('Class not found');
      }
      const [created] = await db
        .insert(knowledgeDocuments)
        .values({
          subjectId: input.subjectId,
          classId: input.classId,
          chapter: input.chapter.trim(),
          docType: input.docType,
          title: input.title.trim(),
          bodyText: body,
          sourceFileName: input.sourceFileName ?? null,
          uploadedByAuthUserId: actor.userId,
        })
        .returning();
      return toView(created!);
    });
  }

  async extractPdfText(tenant: TenantContext, actor: TeachersActor, pdfBase64: string): Promise<string> {
    const runtime = await this.ai.getRuntime(tenant.id);
    return this.meter.run({
      tenant,
      feature: 'pdf',
      model: runtime.chatModel,
      attribution: { actorAuthUserId: actor.userId },
      estimatedInputTokens: Math.ceil(pdfBase64.length / 4),
      maxOutputTokens: 8192,
      call: async () => {
        const result = await runtime.provider.extractPdfText({ model: runtime.chatModel, pdfBase64 });
        return { value: result.text, usage: result.usage };
      },
    });
  }

  async publishDocument(tenant: TenantContext, actor: TeachersActor, documentId: string) {
    const doc = await withTenantDb(tenant.schemaName, async (db) => {
      const row = await loadDocument(db, documentId);
      await assertCanManageSubject(db, actor, row.subjectId);
      if (row.status === 'archived') throw new BadRequestError('Archived documents cannot be published');
      return row;
    });

    const runtime = await this.ai.getRuntime(tenant.id);
    const pieces = chunkText(doc.bodyText);
    if (pieces.length === 0) throw new BadRequestError('Nothing to index in this document');
    const vectors = await this.meter.run({
      tenant,
      feature: 'embed',
      model: runtime.embeddingModel,
      attribution: { subjectId: doc.subjectId, classId: doc.classId, actorAuthUserId: actor.userId },
      estimatedInputTokens: pieces.reduce((sum, piece) => sum + estimateTokens(piece), 0),
      maxOutputTokens: 0,
      call: async () => {
        const result = await runtime.provider.embedTexts({
          model: runtime.embeddingModel,
          texts: pieces,
          taskType: 'RETRIEVAL_DOCUMENT',
          dimensions: runtime.embeddingDimensions,
        });
        return { value: result.vectors, usage: result.usage };
      },
    });

    return withTenantDb(tenant.schemaName, async (db) => {
      const updated = await db.transaction(async (tx) => {
        await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId));
        await tx.insert(knowledgeChunks).values(
          pieces.map((content, index) => ({
            documentId,
            chunkIndex: index,
            content,
            embedding: vectors[index]!,
            subjectId: doc.subjectId,
            classId: doc.classId,
            chapter: doc.chapter,
            docType: doc.docType,
          })),
        );
        const [row] = await tx
          .update(knowledgeDocuments)
          .set({
            status: 'published',
            chunkCount: pieces.length,
            embeddingModel: runtime.embeddingModel,
            publishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(knowledgeDocuments.id, documentId))
          .returning();
        return row!;
      });
      return toView(updated);
    });
  }

  async archiveDocument(tenant: TenantContext, actor: TeachersActor, documentId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const row = await loadDocument(db, documentId);
      await assertCanManageSubject(db, actor, row.subjectId);
      return db.transaction(async (tx) => {
        await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId));
        const [updated] = await tx
          .update(knowledgeDocuments)
          .set({ status: 'archived', chunkCount: 0, updatedAt: new Date() })
          .where(eq(knowledgeDocuments.id, documentId))
          .returning();
        return toView(updated!);
      });
    });
  }

  async getInsights(tenant: TenantContext, actor: TeachersActor, subjectId: string): Promise<SubjectInsights> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const since = new Date(Date.now() - ALERT_WINDOW_DAYS * 24 * 60 * 60 * 1000);

      const askedQuery = db
        .select({
          chapter: aiDoubtLogs.chapter,
          questions: count(),
          students: countDistinct(aiDoubtLogs.studentId),
        })
        .from(aiDoubtLogs)
        .where(and(eq(aiDoubtLogs.subjectId, subjectId), gte(aiDoubtLogs.createdAt, since)))
        .groupBy(aiDoubtLogs.chapter)
        .orderBy(desc(count()));

      const [, askedRows, published, [pending]] = await Promise.all([
        assertCanManageSubject(db, actor, subjectId),
        askedQuery,
        db
          .select({ chapter: knowledgeDocuments.chapter })
          .from(knowledgeDocuments)
          .where(
            and(
              eq(knowledgeDocuments.subjectId, subjectId),
              eq(knowledgeDocuments.status, 'published'),
              inArray(knowledgeDocuments.docType, TEACHER_DOC_TYPES),
            ),
          ),
        db
          .select({ value: count() })
          .from(doubtTickets)
          .where(and(eq(doubtTickets.subjectId, subjectId), eq(doubtTickets.status, 'pending'))),
      ]);
      const publishedTeacherChapters = new Set(published.map((row) => row.chapter));

      const chapters = askedRows.map((row) => ({
        chapter: row.chapter,
        questions: Number(row.questions),
        students: Number(row.students),
        hasTeacherNotes: publishedTeacherChapters.has(row.chapter),
      }));

      const alerts = chapters
        .filter((c) => c.students >= ALERT_STUDENT_THRESHOLD && !c.hasTeacherNotes)
        .map((c) => ({
          chapter: c.chapter,
          students: c.students,
          message: `${c.students} students asked doubts on ${c.chapter} this week. Upload notes for this chapter.`,
        }));

      return {
        windowDays: ALERT_WINDOW_DAYS,
        chapters,
        alerts,
        pendingEscalations: Number(pending?.value ?? 0),
      };
    });
  }
}
