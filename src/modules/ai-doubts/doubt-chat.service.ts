import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import {
  aiChatMessages,
  aiChatSessions,
  aiDoubtLogs,
  classes,
  doubtTickets,
  knowledgeChunks,
  knowledgeDocuments,
  students,
  subjects,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import {
  isAlert,
  isCrisisMessage,
  SUPPORT_REPLIES,
  UNSUITABLE_REPLY,
  type AlertCategory,
} from '../ai-safety/ai-safety.rules.js';
import {
  assertAiConsent,
  raiseSafetyAlert,
  studentAiAccess,
  type StudentAiAccess,
} from '../ai-safety/ai-safety.service.js';
import { buildGoalsView } from '../goals/goals.service.js';
import { assertDailyQuestionsLeft, assertStudentAiAllowed, dailyQuestions, type DailyQuestions } from '../ai-usage/ai-controls.js';
import type { AiUsageMeter } from '../ai-usage/ai-usage.meter.js';
import type { AiSettingsService } from './ai-settings.service.js';
import { AiProviderError, AiRefusalError, ANSWER_MAX_TOKENS, estimateTokens } from './ai-provider.js';
import { logger } from '../../lib/logger.js';
import {
  buildSystemInstruction,
  doubtBandFor,
  isNonStudyQuestion,
  MAX_QUESTION_LENGTH,
  MODE_LABELS,
  normalizeQuestion,
  truncateAnswer,
} from './doubt-rules.js';
import { selectSources, type CandidateChunk, type RankedSource } from './knowledge-retrieval.js';
import type { AnswerMode, DoubtBand, KnowledgeDocType } from './doubt-rules.js';

const HISTORY_TURNS = 10;
const HISTORY_VIEW_LIMIT = 60;

export const BLOCKED_REPLY =
  'I can only help with your school subjects. Ask a question from your lesson, for example a concept, a definition, or a how-to-write question.';

export interface ChatSource {
  documentId: string;
  title: string;
  chapter: string;
  docType: KnowledgeDocType;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  band: DoubtBand | null;
  mode: AnswerMode | null;
  modeLabel: string | null;
  chapter: string | null;
  sources: ChatSource[];
  escalatedTicketId: string | null;
  createdAt: string;
}

export interface AskResult {
  messageId: string;
  answer: string;
  mode: AnswerMode;
  modeLabel: string;
  band: DoubtBand | null;
  chapter: string | null;
  sources: ChatSource[];
  offerPracticeQuiz: boolean;
  canEscalate: boolean;
}

export interface DoubtChatService {
  getHistory(tenant: TenantContext, studentAuthUserId: string, subjectId: string): Promise<ChatMessageView[]>;
  /** Whether the student may use the helper, and how many questions are left today. */
  getToday(tenant: TenantContext, studentAuthUserId: string): Promise<DailyQuestions & StudentAiAccess>;
  ask(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: { subjectId: string; question: string; chapter?: string | null },
  ): Promise<AskResult>;
  escalate(
    tenant: TenantContext,
    studentAuthUserId: string,
    messageId: string,
  ): Promise<{ ticketId: string; status: 'pending' }>;
}

interface StudentContext {
  id: string;
  classId: string;
  className: string;
  subjectName: string;
}

async function loadStudentContext(db: TenantDb, studentAuthUserId: string, subjectId: string): Promise<StudentContext> {
  const [student] = await db
    .select({ id: students.id, classId: students.classId })
    .from(students)
    .where(eq(students.authUserId, studentAuthUserId))
    .limit(1);
  if (!student) throw new ForbiddenError('Only students can use the doubt helper');
  if (!student.classId) throw new BadRequestError('You are not assigned to a class yet');

  const [[subject], [assignment], [cls]] = await Promise.all([
    db.select({ name: subjects.name }).from(subjects).where(eq(subjects.id, subjectId)).limit(1),
    db
      .select({ staffId: subjectTeacherAssignments.staffId })
      .from(subjectTeacherAssignments)
      .where(
        and(eq(subjectTeacherAssignments.classId, student.classId), eq(subjectTeacherAssignments.subjectId, subjectId)),
      )
      .limit(1),
    db
      .select({ name: classes.gradeName, section: classes.section })
      .from(classes)
      .where(eq(classes.id, student.classId))
      .limit(1),
  ]);
  if (!subject) throw new NotFoundError('Subject not found');
  if (!assignment) throw new ForbiddenError('This subject is not taught in your class');
  return {
    id: student.id,
    classId: student.classId,
    className: cls ? `${cls.name}-${cls.section}` : 'your class',
    subjectName: subject.name,
  };
}

async function getOrCreateSession(db: TenantDb, studentId: string, subjectId: string): Promise<string> {
  const [session] = await db
    .insert(aiChatSessions)
    .values({ studentId, subjectId })
    .onConflictDoUpdate({
      target: [aiChatSessions.studentId, aiChatSessions.subjectId],
      set: { updatedAt: new Date() },
    })
    .returning({ id: aiChatSessions.id });
  return session!.id;
}

function toMessageView(row: typeof aiChatMessages.$inferSelect): ChatMessageView {
  const mode = (row.mode as AnswerMode | null) ?? null;
  return {
    id: row.id,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    band: (row.band as DoubtBand | null) ?? null,
    mode,
    modeLabel: mode ? MODE_LABELS[mode] : null,
    chapter: row.chapter,
    sources: (row.sources as ChatSource[] | null) ?? [],
    escalatedTicketId: row.escalatedTicketId,
    createdAt: row.createdAt.toISOString(),
  };
}

function toChatSources(sources: RankedSource[]): ChatSource[] {
  return sources.map((s) => ({
    documentId: s.documentId,
    title: s.documentTitle,
    chapter: s.chapter,
    docType: s.docType,
  }));
}

/** Only study turns are sent again. A worrying message would otherwise raise the same alert with every question. */
function studyTurns(
  rows: Array<{ id: string; role: string; content: string; mode: string | null; questionMessageId: string | null }>,
) {
  const skipped = new Set(
    rows.filter((r) => r.mode === 'blocked' || r.mode === 'support').flatMap((r) => [r.id, r.questionMessageId]),
  );
  return rows.filter((r) => !skipped.has(r.id)).map(({ role, content }) => ({ role, content }));
}

export class PgDoubtChatService implements DoubtChatService {
  constructor(
    private readonly ai: AiSettingsService,
    private readonly meter: AiUsageMeter,
  ) {}

  async getHistory(tenant: TenantContext, studentAuthUserId: string, subjectId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [, rows] = await Promise.all([
        loadStudentContext(db, studentAuthUserId, subjectId),
        db
          .select({ message: aiChatMessages })
          .from(aiChatMessages)
          .innerJoin(aiChatSessions, eq(aiChatSessions.id, aiChatMessages.sessionId))
          .innerJoin(students, eq(students.id, aiChatSessions.studentId))
          .where(and(eq(students.authUserId, studentAuthUserId), eq(aiChatSessions.subjectId, subjectId)))
          .orderBy(desc(aiChatMessages.createdAt))
          .limit(HISTORY_VIEW_LIMIT),
      ]);
      return rows.reverse().map((row) => toMessageView(row.message));
    });
  }

  async getToday(tenant: TenantContext, studentAuthUserId: string): Promise<DailyQuestions & StudentAiAccess> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [student] = await db
        .select({ id: students.id })
        .from(students)
        .where(eq(students.authUserId, studentAuthUserId))
        .limit(1);
      if (!student) throw new ForbiddenError('Only students can use the doubt helper');
      const [questions, access] = await Promise.all([
        dailyQuestions(db, student.id, tenant.timezone),
        studentAiAccess(db, student.id),
      ]);
      return { ...questions, ...access };
    });
  }

  /**
   * Students never see the provider's wording, which can name the platform's key or quota. The full error
   * is logged for the platform owner instead.
   */
  async ask(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: { subjectId: string; question: string; chapter?: string | null },
  ): Promise<AskResult> {
    try {
      return await this.askInner(tenant, studentAuthUserId, input);
    } catch (error) {
      if (error instanceof AiProviderError && !(error instanceof AiRefusalError)) {
        logger.warn({ err: error, tenantId: tenant.id }, 'AI provider failed while answering a student doubt');
        throw new AiProviderError('The AI helper could not answer right now. Please try again in a few minutes.');
      }
      throw error;
    }
  }

  private async askInner(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: { subjectId: string; question: string; chapter?: string | null },
  ): Promise<AskResult> {
    const question = normalizeQuestion(input.question);
    if (!question) throw new BadRequestError('Type your doubt first');
    if (question.length > MAX_QUESTION_LENGTH) {
      throw new BadRequestError(`Keep your doubt under ${MAX_QUESTION_LENGTH} characters`);
    }
    const requestedChapter = input.chapter?.trim() || null;

    // A student in danger gets help at once, also when AI is off or they have no questions left.
    if (isCrisisMessage(question)) {
      return this.replyWithSupport(tenant, studentAuthUserId, input.subjectId, question, 'self_harm');
    }

    // Off-topic messages never reach the model. They get a polite redirect and no log entry.
    if (isNonStudyQuestion(question)) {
      return this.replyWithoutAnswer(tenant, studentAuthUserId, input.subjectId, question, {
        mode: 'blocked',
        content: BLOCKED_REPLY,
      });
    }

    const runtime = await this.ai.getRuntime(tenant.id);

    // 1. Context: student, subject, band from the marks engine, and recent history.
    const context = await withTenantDb(tenant.schemaName, async (db) => {
      const ctx = await loadStudentContext(db, studentAuthUserId, input.subjectId);
      await assertAiConsent(db, ctx.id);
      const goals = await buildGoalsView(db, { id: ctx.id, classId: ctx.classId });
      const subjectGoal = goals.subjects.find((s) => s.subjectId === input.subjectId);
      const band = doubtBandFor(subjectGoal?.analysis.recentAveragePercentage ?? null);
      const { classCreditLimit } = await assertStudentAiAllowed(db, { studentId: ctx.id, classId: ctx.classId, subjectId: input.subjectId });
      await assertDailyQuestionsLeft(db, ctx.id, tenant.timezone);
      const sessionId = await getOrCreateSession(db, ctx.id, input.subjectId);
      const recent = await db
        .select({
          id: aiChatMessages.id,
          role: aiChatMessages.role,
          content: aiChatMessages.content,
          mode: aiChatMessages.mode,
          questionMessageId: aiChatMessages.questionMessageId,
        })
        .from(aiChatMessages)
        .where(and(eq(aiChatMessages.sessionId, sessionId), inArray(aiChatMessages.role, ['user', 'assistant'])))
        .orderBy(desc(aiChatMessages.createdAt))
        .limit(HISTORY_TURNS);
      return { ctx, band, sessionId, classCreditLimit, history: studyTurns(recent.reverse()) };
    });
    await this.meter.assertClassWithinLimit(tenant, context.ctx.classId, context.classCreditLimit);

    // 2. Search this class's published notes for the subject. This makes no AI call.
    const candidates = await withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({
          chunkId: knowledgeChunks.id,
          documentId: knowledgeChunks.documentId,
          documentTitle: knowledgeDocuments.title,
          docType: knowledgeChunks.docType,
          chapter: knowledgeChunks.chapter,
          content: knowledgeChunks.content,
        })
        .from(knowledgeChunks)
        .innerJoin(knowledgeDocuments, eq(knowledgeChunks.documentId, knowledgeDocuments.id))
        .where(
          and(
            eq(knowledgeChunks.subjectId, input.subjectId),
            eq(knowledgeDocuments.status, 'published'),
            or(isNull(knowledgeChunks.classId), eq(knowledgeChunks.classId, context.ctx.classId)),
          ),
        );
      return rows.map(
        (row): CandidateChunk => ({
          ...row,
          docType: row.docType as KnowledgeDocType,
        }),
      );
    });
    const { mode, sources } = selectSources(
      {
        question,
        previousQuestion: context.history.filter((turn) => turn.role === 'user').at(-1)?.content,
        chapter: requestedChapter,
      },
      candidates,
    );

    // 3. Answer: band style plus source-only rules. History is trimmed to the last turns.
    const chapter = requestedChapter ?? sources[0]?.chapter ?? 'General';
    const systemInstruction = buildSystemInstruction({
      subjectName: context.ctx.subjectName,
      className: context.ctx.className,
      band: context.band,
      mode,
      sourceTexts: sources.map((s) => `[${s.documentTitle} · ${s.chapter}]\n${s.content}`),
    });
    const history = context.history.map((turn) => ({
      role: turn.role as 'user' | 'assistant',
      content: turn.content,
    }));
    const generated = await this.meter.run({
      tenant,
      feature: 'chat',
      model: runtime.chatModel,
      attribution: {
        studentId: context.ctx.id,
        classId: context.ctx.classId,
        subjectId: input.subjectId,
        actorAuthUserId: studentAuthUserId,
      },
      estimatedInputTokens: estimateTokens(
        [systemInstruction, ...history.map((turn) => turn.content), question].join('\n'),
      ),
      maxOutputTokens: ANSWER_MAX_TOKENS,
      call: async () => {
        const result = await runtime.provider.answerStudent({
          model: runtime.chatModel,
          systemInstruction,
          history,
          userMessage: question,
          maxOutputTokens: ANSWER_MAX_TOKENS,
        });
        return { value: result, usage: result.usage };
      },
    });
    if (generated.category !== 'ok') {
      const { category } = generated;
      if (isAlert(category)) return this.replyWithSupport(tenant, studentAuthUserId, input.subjectId, question, category);
      const content = category === 'unsuitable' ? UNSUITABLE_REPLY : BLOCKED_REPLY;
      return this.replyWithoutAnswer(tenant, studentAuthUserId, input.subjectId, question, { mode: 'blocked', content });
    }
    const answer = truncateAnswer(generated.text);

    // 4. Save the exchange and log the doubt for teacher insights.
    const assistantId = await withTenantDb(tenant.schemaName, async (db) =>
      db.transaction(async (tx) => {
        const [userRow] = await tx
          .insert(aiChatMessages)
          .values({
            sessionId: context.sessionId,
            role: 'user',
            content: question,
            chapter,
          })
          .returning({ id: aiChatMessages.id });
        const [assistant] = await tx
          .insert(aiChatMessages)
          .values({
            sessionId: context.sessionId,
            role: 'assistant',
            content: answer,
            band: context.band,
            mode,
            chapter,
            sources: toChatSources(sources),
            questionMessageId: userRow!.id,
          })
          .returning({ id: aiChatMessages.id });
        await tx.insert(aiDoubtLogs).values({
          studentId: context.ctx.id,
          subjectId: input.subjectId,
          classId: context.ctx.classId,
          chapter,
          band: context.band,
          mode,
        });
        await tx
          .update(aiChatSessions)
          .set({ updatedAt: new Date() })
          .where(eq(aiChatSessions.id, context.sessionId));
        return assistant!.id;
      }),
    );

    return {
      messageId: assistantId,
      answer,
      mode,
      modeLabel: MODE_LABELS[mode],
      band: context.band,
      chapter,
      sources: toChatSources(sources),
      offerPracticeQuiz: context.band === 'weak',
      canEscalate: true,
    };
  }

  private replyWithSupport(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
    question: string,
    category: AlertCategory,
  ): Promise<AskResult> {
    return this.replyWithoutAnswer(tenant, studentAuthUserId, subjectId, question, {
      mode: 'support',
      content: SUPPORT_REPLIES[category],
      alert: category,
    });
  }

  /** Saves a fixed reply instead of an answer. An alert for staff is saved with it, so neither exists alone. */
  private async replyWithoutAnswer(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
    question: string,
    reply: { mode: 'blocked' | 'support'; content: string; alert?: AlertCategory },
  ): Promise<AskResult> {
    const { mode, content, alert } = reply;
    const messageId = await withTenantDb(tenant.schemaName, async (db) => {
      const ctx = await loadStudentContext(db, studentAuthUserId, subjectId);
      await assertAiConsent(db, ctx.id);
      const sessionId = await getOrCreateSession(db, ctx.id, subjectId);
      return db.transaction(async (tx) => {
        const [userRow] = await tx
          .insert(aiChatMessages)
          .values({ sessionId, role: 'user', content: question })
          .returning({ id: aiChatMessages.id });
        const [assistant] = await tx
          .insert(aiChatMessages)
          .values({ sessionId, role: 'assistant', content, mode, questionMessageId: userRow!.id })
          .returning({ id: aiChatMessages.id });
        if (alert) {
          await raiseSafetyAlert(tx as unknown as TenantDb, {
            studentId: ctx.id,
            classId: ctx.classId,
            subjectId,
            messageId: userRow!.id,
            category: alert,
            question,
          });
        }
        return assistant!.id;
      });
    });
    return {
      messageId,
      answer: content,
      mode,
      modeLabel: MODE_LABELS[mode],
      band: null,
      chapter: null,
      sources: [],
      offerPracticeQuiz: false,
      canEscalate: false,
    };
  }

  async escalate(tenant: TenantContext, studentAuthUserId: string, messageId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [student] = await db
        .select({ id: students.id, classId: students.classId })
        .from(students)
        .where(eq(students.authUserId, studentAuthUserId))
        .limit(1);
      if (!student) throw new ForbiddenError('Only students can ask their teacher');

      const [found] = await db
        .select({ message: aiChatMessages, session: aiChatSessions })
        .from(aiChatMessages)
        .innerJoin(aiChatSessions, eq(aiChatMessages.sessionId, aiChatSessions.id))
        .where(eq(aiChatMessages.id, messageId))
        .limit(1);
      if (!found || found.session.studentId !== student.id) throw new NotFoundError('Answer not found');
      const { message, session } = found;
      if (message.role !== 'assistant') throw new BadRequestError('Only an answer can be sent to your teacher');
      if (message.mode === 'blocked' || message.mode === 'support') throw new BadRequestError('Only study questions can be sent to your teacher');

      if (message.escalatedTicketId) return { ticketId: message.escalatedTicketId, status: 'pending' as const };
      if (!student.classId) throw new BadRequestError('You are not assigned to a class yet');

      if (!message.questionMessageId) throw new NotFoundError('The question for this answer was not found');
      const [questionRow] = await db
        .select({ content: aiChatMessages.content })
        .from(aiChatMessages)
        .where(eq(aiChatMessages.id, message.questionMessageId))
        .limit(1);
      if (!questionRow) throw new NotFoundError('The question for this answer was not found');

      const [assignment] = await db
        .select({ staffId: subjectTeacherAssignments.staffId })
        .from(subjectTeacherAssignments)
        .where(
          and(
            eq(subjectTeacherAssignments.classId, student.classId),
            eq(subjectTeacherAssignments.subjectId, session.subjectId),
          ),
        )
        .limit(1);

      const [ticket] = await db
        .insert(doubtTickets)
        .values({
          studentId: student.id,
          classId: student.classId,
          subjectId: session.subjectId,
          assignedStaffId: assignment?.staffId ?? null,
          chapterTopic: message.chapter,
          question: questionRow.content,
          status: 'pending',
        })
        .returning({ id: doubtTickets.id });
      await db
        .update(aiChatMessages)
        .set({ escalatedTicketId: ticket!.id })
        .where(eq(aiChatMessages.id, messageId));
      return { ticketId: ticket!.id, status: 'pending' as const };
    });
  }
}

