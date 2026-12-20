import { and, eq, exists, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { hasAnyPermission, hasPermission, type Role } from '../../auth/roles.js';
import {
  classes,
  staffProfiles,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError } from '../../lib/errors.js';

export interface TeachersActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

/** School Admin, Exam Coordinator, or a Sub Admin holding the exams grant. */
export function managesAllExams(actor: TeachersActor): boolean {
  const grants = actor.departmentPermissions ?? [];
  return (
    hasPermission(actor.effectiveRoles, 'exams:manage', grants) ||
    // A Sub Admin has no classes of their own, so a direct marks grant covers the whole school.
    (actor.effectiveRoles.includes('SUB_ADMIN') &&
      hasPermission(['SUB_ADMIN'], 'marks:enter', grants))
  );
}

/** Staff who may look at every class's marks, even where they cannot change them. */
export function viewsAllExams(actor: TeachersActor): boolean {
  return (
    managesAllExams(actor) ||
    hasAnyPermission(
      actor.effectiveRoles,
      ['school:academics:manage', 'school:teachers:manage'],
      actor.departmentPermissions ?? [],
    )
  );
}

/** Staff who handle doubts for the whole school rather than for their own classes. */
export function managesAllDoubts(actor: TeachersActor): boolean {
  return (
    actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN')
  );
}

type IdSource = PgColumn | string;

/** SQL condition: the user teaches this subject in this class. */
export function isSubjectTeacherOf(
  db: TenantDb,
  userId: string,
  classId: IdSource,
  subjectId: IdSource,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(subjectTeacherAssignments)
      .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
      .where(
        and(
          eq(subjectTeacherAssignments.classId, classId),
          eq(subjectTeacherAssignments.subjectId, subjectId),
          eq(staffProfiles.authUserId, userId),
          eq(staffProfiles.isActive, true),
        ),
      ),
  );
}

/**
 * SQL condition: the user is the class teacher of this class.
 * Never pass `classes.id`: the subquery reads `classes` too, so it would compare the column with itself.
 */
export function isClassTeacherOf(db: TenantDb, userId: string, classId: IdSource): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(classes)
      .innerJoin(staffProfiles, eq(classes.classTeacherStaffId, staffProfiles.id))
      .where(
        and(
          eq(classes.id, classId),
          eq(staffProfiles.authUserId, userId),
          eq(staffProfiles.isActive, true),
        ),
      ),
  );
}

/** SQL condition: the user may enter marks here, as subject teacher or as class teacher. */
/** SQL condition: the user teaches any subject in this class, or is its class teacher. */
export function teachesClass(db: TenantDb, userId: string, classId: IdSource): SQL {
  const teachesSubject = exists(
    db
      .select({ one: sql`1` })
      .from(subjectTeacherAssignments)
      .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
      .where(
        and(
          eq(subjectTeacherAssignments.classId, classId),
          eq(staffProfiles.authUserId, userId),
          eq(staffProfiles.isActive, true),
        ),
      ),
  );
  return or(isClassTeacherOf(db, userId, classId), teachesSubject)!;
}

export function teachesExam(
  db: TenantDb,
  userId: string,
  classId: IdSource,
  subjectId: IdSource,
): SQL {
  return or(
    isSubjectTeacherOf(db, userId, classId, subjectId),
    isClassTeacherOf(db, userId, classId),
  )!;
}

export async function getExamAccess(
  db: TenantDb,
  actor: TeachersActor,
  target: { classId: string; subjectId: string },
): Promise<{ canView: boolean; canEdit: boolean }> {
  if (managesAllExams(actor)) return { canView: true, canEdit: true };
  const result = await db.execute<{ teaches: boolean }>(
    sql`SELECT ${teachesExam(db, actor.userId, target.classId, target.subjectId)} AS teaches`,
  );
  const canEdit = result.rows[0]?.teaches === true;
  return { canView: canEdit || viewsAllExams(actor), canEdit };
}

export async function requireExamEdit(
  db: TenantDb,
  actor: TeachersActor,
  target: { classId: string; subjectId: string },
): Promise<void> {
  if (!(await getExamAccess(db, actor, target)).canEdit) {
    throw new ForbiddenError('You can only do this for a class and subject you teach');
  }
}
