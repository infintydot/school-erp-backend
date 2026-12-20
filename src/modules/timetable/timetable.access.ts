import { and, eq } from 'drizzle-orm';
import { hasPermission, type Role } from '../../auth/roles.js';
import { classes, staffProfiles } from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError } from '../../lib/errors.js';

export interface TimetableActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

/** School-wide managers edit every class. A class teacher edits only the class they are in charge of. */
export async function assertCanManageClassTimetable(
  db: TenantDb,
  classId: string,
  actor: TimetableActor,
): Promise<void> {
  const { userId, effectiveRoles, departmentPermissions = [] } = actor;
  if (
    effectiveRoles.includes('SCHOOL_ADMIN') ||
    effectiveRoles.includes('ACADEMIC_COORDINATOR') ||
    (effectiveRoles.includes('SUB_ADMIN') && hasPermission(effectiveRoles, 'timetable:manage', departmentPermissions))
  ) {
    return;
  }
  if (effectiveRoles.includes('CLASS_TEACHER')) {
    const [own] = await db
      .select({ id: classes.id })
      .from(classes)
      .innerJoin(staffProfiles, eq(staffProfiles.id, classes.classTeacherStaffId))
      .where(and(eq(classes.id, classId), eq(staffProfiles.authUserId, userId)))
      .limit(1);
    if (own) return;
    throw new ForbiddenError('Class Teachers can only edit the timetable for their assigned class');
  }
  throw new ForbiddenError('You do not have permission to manage class timetables');
}
