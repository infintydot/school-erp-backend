import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  aiChatMessages,
  aiChatSessions,
  aiConsents,
  aiSafetyFlags,
  classes,
  students,
  subjects,
  tenantAuditLogs,
} from '../../db/schemas/tenant.schema.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { isClassTeacherOf, type TeachersActor } from '../teachers/teaching-access.js';
import {
  CONSENT_DECLINED,
  CONSENT_MISSING,
  NOTICE_MISSING,
  type AlertCategory,
  type ReportReason,
} from './ai-safety.rules.js';

export type ConsentStatus = 'granted' | 'declined' | 'missing';

export interface StudentAiAccess {
  consent: ConsentStatus;
  /** The student confirmed that they are talking to an AI. */
  noticeAccepted: boolean;
}

export interface ConsentView {
  status: ConsentStatus;
  source: 'parent' | 'school' | null;
  guardianName: string | null;
  recordedAt: string | null;
}

export interface ConsentClass {
  classId: string;
  className: string;
  students: number;
  granted: number;
}

export interface ConsentStudent extends ConsentView {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  parentName: string;
}

export interface SafetyFlagView {
  id: string;
  kind: 'alert' | 'report';
  category: string;
  studentName: string;
  className: string | null;
  subjectName: string | null;
  parentName: string;
  parentPhone: string;
  question: string;
  answer: string | null;
  studentNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

const MAX_FLAGS = 100;

type ConsentRow = typeof aiConsents.$inferSelect;

function statusOf(row: Pick<ConsentRow, 'granted'> | null | undefined): ConsentStatus {
  if (!row) return 'missing';
  return row.granted ? 'granted' : 'declined';
}

function toConsentView(row: ConsentRow | null | undefined): ConsentView {
  return {
    status: statusOf(row),
    source: (row?.source as ConsentView['source'] | undefined) ?? null,
    guardianName: row?.guardianName ?? null,
    recordedAt: row?.recordedAt.toISOString() ?? null,
  };
}

export async function studentAiAccess(db: TenantDb, studentId: string): Promise<StudentAiAccess> {
  const [row] = await db
    .select({ granted: aiConsents.granted, noticeAt: aiConsents.studentNoticeAt })
    .from(aiConsents)
    .where(eq(aiConsents.studentId, studentId))
    .limit(1);
  return { consent: statusOf(row), noticeAccepted: Boolean(row?.noticeAt) };
}

/** Called before a student's message is stored or sent anywhere. */
export async function assertAiConsent(db: TenantDb, studentId: string): Promise<void> {
  const access = await studentAiAccess(db, studentId);
  if (access.consent === 'missing') throw new ForbiddenError(CONSENT_MISSING);
  if (access.consent === 'declined') throw new ForbiddenError(CONSENT_DECLINED);
  if (!access.noticeAccepted) throw new ForbiddenError(NOTICE_MISSING);
}

export async function raiseSafetyAlert(
  db: TenantDb,
  input: {
    studentId: string;
    classId: string;
    subjectId: string;
    messageId: string;
    category: AlertCategory;
    question: string;
  },
): Promise<void> {
  await db.insert(aiSafetyFlags).values({ ...input, kind: 'alert' });
}

/**
 * Saves the latest answer for these students. Saying no also deletes their saved AI chats. Alerts and reports
 * stay, because staff may still have to act on them.
 */
async function saveConsent(
  db: TenantDb,
  input: {
    students: Array<{ id: string; guardianName: string }>;
    granted: boolean;
    source: 'parent' | 'school';
    actor: { userId: string; role: string };
  },
): Promise<void> {
  const { granted, source, actor } = input;
  const ids = input.students.map((s) => s.id);
  const values = {
    granted,
    source,
    recordedByAuthUserId: actor.userId,
    recordedAt: new Date(),
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(aiConsents)
      .values(input.students.map((s) => ({ ...values, studentId: s.id, guardianName: s.guardianName })))
      .onConflictDoUpdate({
        target: aiConsents.studentId,
        set: {
          ...values,
          guardianName: sql`excluded.guardian_name`,
          // After a "no", the student reads the notice again if the answer changes back.
          ...(granted ? {} : { studentNoticeAt: null }),
        },
      });
    if (!granted) await tx.delete(aiChatSessions).where(inArray(aiChatSessions.studentId, ids));
    await tx.insert(tenantAuditLogs).values(
      ids.map((id) => ({
        actorId: actor.userId,
        actorRole: actor.role,
        action: 'AI_CONSENT_RECORDED',
        entityType: 'student',
        entityId: id,
        metadata: { granted, source },
      })),
    );
  });
}

function requireSchoolAdmin(actor: TeachersActor): void {
  if (!actor.effectiveRoles.includes('SCHOOL_ADMIN')) {
    throw new ForbiddenError('Only the school admin can manage consent for the AI helper');
  }
}

export class AiSafetyService {
  // --- Student ---

  async acceptNotice(tenant: TenantContext, studentAuthUserId: string): Promise<void> {
    await withTenantDb(tenant.schemaName, async (db) => {
      const student = await loadStudentByUser(db, studentAuthUserId);
      const updated = await db
        .update(aiConsents)
        .set({ studentNoticeAt: new Date() })
        .where(and(eq(aiConsents.studentId, student.id), eq(aiConsents.granted, true)))
        .returning({ studentId: aiConsents.studentId });
      if (updated.length === 0) throw new ForbiddenError(CONSENT_MISSING);
    });
  }

  /** A student says that an answer is wrong or not right for them. One report for each answer. */
  async reportAnswer(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: { messageId: string; reason: ReportReason; note?: string | null },
  ): Promise<void> {
    await withTenantDb(tenant.schemaName, async (db) => {
      const student = await loadStudentByUser(db, studentAuthUserId);
      const [found] = await db
        .select({ message: aiChatMessages, session: aiChatSessions })
        .from(aiChatMessages)
        .innerJoin(aiChatSessions, eq(aiChatMessages.sessionId, aiChatSessions.id))
        .where(and(eq(aiChatMessages.id, input.messageId), eq(aiChatSessions.studentId, student.id)))
        .limit(1);
      if (!found) throw new NotFoundError('Answer not found');
      if (found.message.role !== 'assistant') throw new BadRequestError('Only an answer can be reported');
      const [question] = found.message.questionMessageId
        ? await db
            .select({ content: aiChatMessages.content })
            .from(aiChatMessages)
            .where(eq(aiChatMessages.id, found.message.questionMessageId))
            .limit(1)
        : [];
      await db
        .insert(aiSafetyFlags)
        .values({
          studentId: student.id,
          classId: student.classId,
          subjectId: found.session.subjectId,
          messageId: input.messageId,
          kind: 'report',
          category: input.reason,
          question: question?.content ?? '',
          answer: found.message.content,
          studentNote: input.note?.trim() || null,
        })
        .onConflictDoNothing();
    });
  }

  // --- Parent ---

  async childConsent(tenant: TenantContext, parentAuthUserId: string, studentId: string): Promise<ConsentView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      await loadOwnChild(db, parentAuthUserId, studentId);
      const [row] = await db.select().from(aiConsents).where(eq(aiConsents.studentId, studentId)).limit(1);
      return toConsentView(row);
    });
  }

  async setChildConsent(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
    granted: boolean,
  ): Promise<void> {
    await withTenantDb(tenant.schemaName, async (db) => {
      const child = await loadOwnChild(db, parentAuthUserId, studentId);
      await saveConsent(db, {
        students: [{ id: studentId, guardianName: child.parentName }],
        granted,
        source: 'parent',
        actor: { userId: parentAuthUserId, role: 'PARENT' },
      });
    });
  }

  // --- School admin: consent ---

  async consentClasses(tenant: TenantContext, actor: TeachersActor): Promise<ConsentClass[]> {
    requireSchoolAdmin(actor);
    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({
          classId: classes.id,
          gradeName: classes.gradeName,
          section: classes.section,
          students: sql<number>`count(${students.id})::int`,
          granted: sql<number>`count(*) FILTER (WHERE ${aiConsents.granted})::int`,
        })
        .from(classes)
        .leftJoin(students, and(eq(students.classId, classes.id), eq(students.status, 'active')))
        .leftJoin(aiConsents, eq(aiConsents.studentId, students.id))
        .groupBy(classes.id)
        .orderBy(asc(classes.gradeName), asc(classes.section));
      return rows.map(({ gradeName, section, ...row }) => ({ ...row, className: `${gradeName}-${section}` }));
    });
  }

  async consentStudents(tenant: TenantContext, actor: TeachersActor, classId: string): Promise<ConsentStudent[]> {
    requireSchoolAdmin(actor);
    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({
          studentId: students.id,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          parentName: students.parentName,
          consent: aiConsents,
        })
        .from(students)
        .leftJoin(aiConsents, eq(aiConsents.studentId, students.id))
        .where(and(eq(students.classId, classId), eq(students.status, 'active')))
        .orderBy(asc(students.fullName));
      return rows.map(({ consent, ...row }) => ({ ...row, ...toConsentView(consent) }));
    });
  }

  /** From signed paper forms. A parent's own "no" can only be changed by that parent. */
  async recordConsent(
    tenant: TenantContext,
    actor: TeachersActor,
    input: { studentIds: string[]; granted: boolean },
  ): Promise<void> {
    requireSchoolAdmin(actor);
    const ids = [...new Set(input.studentIds)];
    await withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({ id: students.id, fullName: students.fullName, guardianName: students.parentName, consent: aiConsents })
        .from(students)
        .leftJoin(aiConsents, eq(aiConsents.studentId, students.id))
        .where(inArray(students.id, ids));
      if (rows.length !== ids.length) throw new NotFoundError('Student not found');
      const declined = rows.filter((r) => r.consent && !r.consent.granted && r.consent.source === 'parent');
      if (input.granted && declined.length > 0) {
        throw new ConflictError(
          `The parent of ${declined.map((r) => r.fullName).join(', ')} said no in their own login. Only they can change that.`,
        );
      }
      await saveConsent(db, {
        students: rows,
        granted: input.granted,
        source: 'school',
        actor: { userId: actor.userId, role: 'SCHOOL_ADMIN' },
      });
    });
  }

  // --- Staff: alerts and reports ---

  /** The school admin sees all of them. A class teacher sees their own class, without reports of abuse. */
  private visibleTo(db: TenantDb, actor: TeachersActor) {
    if (actor.effectiveRoles.includes('SCHOOL_ADMIN')) return undefined;
    // The person a child is afraid of could be a teacher, so these go to the school admin only.
    return and(isClassTeacherOf(db, actor.userId, aiSafetyFlags.classId), ne(aiSafetyFlags.category, 'abuse'));
  }

  async listFlags(tenant: TenantContext, actor: TeachersActor, show: 'open' | 'all'): Promise<SafetyFlagView[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({
          flag: aiSafetyFlags,
          studentName: students.fullName,
          parentName: students.parentName,
          parentPhone: students.parentPhone,
          gradeName: classes.gradeName,
          section: classes.section,
          subjectName: subjects.name,
        })
        .from(aiSafetyFlags)
        .innerJoin(students, eq(students.id, aiSafetyFlags.studentId))
        .leftJoin(classes, eq(classes.id, aiSafetyFlags.classId))
        .leftJoin(subjects, eq(subjects.id, aiSafetyFlags.subjectId))
        .where(and(this.visibleTo(db, actor), show === 'open' ? isNull(aiSafetyFlags.reviewedAt) : undefined))
        // Alerts about a child come before reports about an answer.
        .orderBy(asc(aiSafetyFlags.kind), desc(aiSafetyFlags.createdAt))
        .limit(MAX_FLAGS);
      return rows.map(({ flag, gradeName, section, ...row }) => ({
        ...row,
        id: flag.id,
        kind: flag.kind as SafetyFlagView['kind'],
        category: flag.category,
        className: gradeName ? `${gradeName}-${section}` : null,
        question: flag.question,
        answer: flag.answer,
        studentNote: flag.studentNote,
        createdAt: flag.createdAt.toISOString(),
        reviewedAt: flag.reviewedAt?.toISOString() ?? null,
        reviewNote: flag.reviewNote,
      }));
    });
  }

  async reviewFlag(tenant: TenantContext, actor: TeachersActor, flagId: string, note: string): Promise<void> {
    await withTenantDb(tenant.schemaName, async (db) => {
      const updated = await db
        .update(aiSafetyFlags)
        .set({ reviewedAt: new Date(), reviewedByAuthUserId: actor.userId, reviewNote: note })
        .where(and(eq(aiSafetyFlags.id, flagId), isNull(aiSafetyFlags.reviewedAt), this.visibleTo(db, actor)))
        .returning({ id: aiSafetyFlags.id });
      if (updated.length === 0) throw new NotFoundError('This was already handled, or is not from your class');
    });
  }
}

async function loadStudentByUser(db: TenantDb, authUserId: string) {
  const [student] = await db
    .select({ id: students.id, classId: students.classId })
    .from(students)
    .where(eq(students.authUserId, authUserId))
    .limit(1);
  if (!student) throw new ForbiddenError('Only students can do this');
  return student;
}

async function loadOwnChild(db: TenantDb, parentAuthUserId: string, studentId: string) {
  const [child] = await db
    .select({ parentName: students.parentName })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.parentAuthUserId, parentAuthUserId)))
    .limit(1);
  if (!child) throw new ForbiddenError('This child is not linked to your login');
  return child;
}
