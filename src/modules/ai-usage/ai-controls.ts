import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  aiClassControls,
  aiControlAudit,
  aiStudentControls,
  classes,
  staffProfiles,
  students,
  subjects,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import { isClassTeacherOf } from '../teachers/teaching-access.js';

export const AI_PAUSED_FOR_CLASS = 'AI help is paused for your class by your school.';
export const AI_PAUSED_FOR_STUDENT = 'AI help is paused for you in this subject. Ask your class teacher.';

/**
 * Called before any paid call for a student. Class switch first, then the student-and-subject switch.
 * No row means the switch is on.
 */
export async function assertStudentAiAllowed(
  db: TenantDb,
  input: { studentId: string; classId: string; subjectId: string },
): Promise<void> {
  const [classRow] = await db
    .select({ enabled: aiClassControls.aiEnabled })
    .from(aiClassControls)
    .where(eq(aiClassControls.classId, input.classId))
    .limit(1);
  if (classRow && !classRow.enabled) throw new ForbiddenError(AI_PAUSED_FOR_CLASS);

  const [studentRow] = await db
    .select({ enabled: aiStudentControls.aiEnabled })
    .from(aiStudentControls)
    .where(and(eq(aiStudentControls.studentId, input.studentId), eq(aiStudentControls.subjectId, input.subjectId)))
    .limit(1);
  if (studentRow && !studentRow.enabled) throw new ForbiddenError(AI_PAUSED_FOR_STUDENT);
}

async function assertClassExists(db: TenantDb, classId: string): Promise<void> {
  const [cls] = await db.select({ id: classes.id }).from(classes).where(eq(classes.id, classId)).limit(1);
  if (!cls) throw new NotFoundError('Class not found');
}

/** School admin only. Turns AI help on or off for every student in a class. */
export async function setClassAi(
  db: TenantDb,
  actor: TeachersActor,
  input: { classId: string; enabled: boolean; reason: string | null },
): Promise<void> {
  if (!actor.effectiveRoles.includes('SCHOOL_ADMIN')) {
    throw new ForbiddenError('Only the school admin can turn AI help on or off for a class');
  }
  await assertClassExists(db, input.classId);
  await db.transaction(async (tx) => {
    await tx
      .insert(aiClassControls)
      .values({ classId: input.classId, aiEnabled: input.enabled, updatedByAuthUserId: actor.userId })
      .onConflictDoUpdate({
        target: aiClassControls.classId,
        set: { aiEnabled: input.enabled, updatedByAuthUserId: actor.userId, updatedAt: new Date() },
      });
    await tx.insert(aiControlAudit).values({
      actorAuthUserId: actor.userId,
      scope: 'class',
      classId: input.classId,
      aiEnabled: input.enabled,
      reason: input.reason,
    });
  });
}

/** School admin, or the class teacher of this student's class. Teaching the subject is not enough. */
export async function setStudentAi(
  db: TenantDb,
  actor: TeachersActor,
  input: { studentId: string; subjectId: string; enabled: boolean; reason: string | null },
): Promise<void> {
  const [student] = await db
    .select({ id: students.id, classId: students.classId })
    .from(students)
    .where(eq(students.id, input.studentId))
    .limit(1);
  if (!student) throw new NotFoundError('Student not found');
  if (!student.classId) throw new ForbiddenError('This student is not assigned to a class yet');

  const [subject] = await db.select({ id: subjects.id }).from(subjects).where(eq(subjects.id, input.subjectId)).limit(1);
  if (!subject) throw new NotFoundError('Subject not found');

  if (!actor.effectiveRoles.includes('SCHOOL_ADMIN')) {
    const [allowed] = await db
      .select({ one: sql<number>`1` })
      .from(students)
      .where(
        and(
          eq(students.id, input.studentId),
          isClassTeacherOf(db, actor.userId, student.classId),
        ),
      )
      .limit(1);
    if (!allowed) throw new ForbiddenError('Only the class teacher can change AI help for this student');
  }

  await db.transaction(async (tx) => {
    await tx
      .insert(aiStudentControls)
      .values({
        studentId: input.studentId,
        subjectId: input.subjectId,
        aiEnabled: input.enabled,
        updatedByAuthUserId: actor.userId,
      })
      .onConflictDoUpdate({
        target: [aiStudentControls.studentId, aiStudentControls.subjectId],
        set: { aiEnabled: input.enabled, updatedByAuthUserId: actor.userId, updatedAt: new Date() },
      });
    await tx.insert(aiControlAudit).values({
      actorAuthUserId: actor.userId,
      scope: 'student',
      classId: student.classId,
      studentId: input.studentId,
      subjectId: input.subjectId,
      aiEnabled: input.enabled,
      reason: input.reason,
    });
  });
}

export interface ClassTeacherAiClass {
  classId: string;
  className: string;
  /** The school admin's switch for the whole class. */
  aiEnabled: boolean;
  subjects: Array<{ subjectId: string; subjectName: string }>;
  students: Array<{
    studentId: string;
    fullName: string;
    rollNumber: string | null;
    /** Subjects where AI help is off for this student. */
    pausedSubjectIds: string[];
  }>;
}

/** The classes this user is the class teacher of, with each student's AI switches. */
export async function listClassTeacherAi(db: TenantDb, actor: TeachersActor): Promise<ClassTeacherAiClass[]> {
  const classRows = await db
    .select({
      id: classes.id,
      gradeName: classes.gradeName,
      section: classes.section,
      aiEnabled: aiClassControls.aiEnabled,
    })
    .from(classes)
    .innerJoin(staffProfiles, eq(staffProfiles.id, classes.classTeacherStaffId))
    .leftJoin(aiClassControls, eq(aiClassControls.classId, classes.id))
    .where(and(eq(staffProfiles.authUserId, actor.userId), eq(staffProfiles.isActive, true)))
    .orderBy(asc(classes.gradeName), asc(classes.section));
  if (classRows.length === 0) return [];
  const classIds = classRows.map((c) => c.id);

  const subjectQuery = db
    .selectDistinct({
      classId: subjectTeacherAssignments.classId,
      subjectId: subjects.id,
      subjectName: subjects.name,
    })
    .from(subjectTeacherAssignments)
    .innerJoin(subjects, eq(subjects.id, subjectTeacherAssignments.subjectId))
    .where(inArray(subjectTeacherAssignments.classId, classIds))
    .orderBy(asc(subjects.name));
  const studentQuery = db
    .select({
      id: students.id,
      fullName: students.fullName,
      rollNumber: students.rollNumber,
      classId: students.classId,
    })
    .from(students)
    .where(and(inArray(students.classId, classIds), eq(students.status, 'active')))
    .orderBy(asc(students.fullName));
  const pausedQuery = db
    .select({ studentId: aiStudentControls.studentId, subjectId: aiStudentControls.subjectId })
    .from(aiStudentControls)
    .innerJoin(students, eq(students.id, aiStudentControls.studentId))
    .where(and(inArray(students.classId, classIds), eq(aiStudentControls.aiEnabled, false)));

  const [subjectRows, studentRows, pausedRows] = await Promise.all([subjectQuery, studentQuery, pausedQuery]);

  return classRows.map((cls) => ({
    classId: cls.id,
    className: `${cls.gradeName}-${cls.section}`,
    aiEnabled: cls.aiEnabled ?? true,
    subjects: subjectRows
      .filter((s) => s.classId === cls.id)
      .map(({ subjectId, subjectName }) => ({ subjectId, subjectName })),
    students: studentRows
      .filter((s) => s.classId === cls.id)
      .map((s) => ({
        studentId: s.id,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        pausedSubjectIds: pausedRows.filter((p) => p.studentId === s.id).map((p) => p.subjectId),
      })),
  }));
}

/** Recent changes to AI switches, newest first. School admin sees all; teachers see the changes they made. */
export async function listControlAudit(db: TenantDb, actor: TeachersActor, limit = 50) {
  const isAdmin = actor.effectiveRoles.includes('SCHOOL_ADMIN');
  const rows = await db
    .select()
    .from(aiControlAudit)
    .where(isAdmin ? undefined : eq(aiControlAudit.actorAuthUserId, actor.userId))
    .orderBy(desc(aiControlAudit.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    scope: row.scope,
    classId: row.classId,
    studentId: row.studentId,
    subjectId: row.subjectId,
    aiEnabled: row.aiEnabled,
    reason: row.reason,
    actorAuthUserId: row.actorAuthUserId,
  }));
}
