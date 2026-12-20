import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { hasPermission, type Role } from '../../auth/roles.js';
import { authUsers } from '../../db/schemas/saas.schema.js';
import {
  classes,
  staffProfiles,
  subjects,
  subjectTeacherAssignments,
  tenantAuditLogs,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';

/**
 * Who gets which staff role.
 * - Class Teacher and Subject Teacher follow the real assignments (Teacher Mapping).
 * - Exam and Academic Coordinator are extra roles that an authorized admin switches on.
 * Roles are kept on the login account. It is in the same database, so it changes in the same transaction.
 */

export const COORDINATOR_ROLES = ['EXAM_COORDINATOR', 'ACADEMIC_COORDINATOR'] as const;
export type CoordinatorRole = (typeof COORDINATOR_ROLES)[number];

export interface RoleGiver {
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

export interface StaffRoles {
  staffId: string;
  fullName: string;
  primaryRole: Role;
  extraRoles: CoordinatorRole[];
  teaches: Array<{ className: string; subjectName: string }>;
  classTeacherOf: string[];
  /** Why the extra roles cannot be changed, or null when they can. */
  locked: 'no_login' | 'own_roles' | 'other_role' | null;
  history: Array<{ changedAt: Date; changedBy: string; added: Role[]; removed: Role[] }>;
}

const isTeacherRole = (role: Role) => role === 'CLASS_TEACHER' || role === 'SUBJECT_TEACHER';
export const isCoordinatorRole = (role: string): role is CoordinatorRole =>
  (COORDINATOR_ROLES as readonly string[]).includes(role);
/** Teachers and coordinators. Finance, HR and admin staff never mix with coordinator roles. */
const canHaveExtraRoles = (primary: Role) => isTeacherRole(primary) || isCoordinatorRole(primary);

/** The roles of someone after their assignments changed. Anyone who teaches is at least a Subject Teacher. */
export function rolesForAssignments(
  primary: Role,
  secondary: readonly Role[],
  now: { classTeacher: boolean; teachesSubject: boolean },
): { primary: Role; secondary: Role[] } {
  const others = secondary.filter((role) => !isTeacherRole(role) && role !== primary);
  if (!isTeacherRole(primary)) {
    if (now.classTeacher) others.push('CLASS_TEACHER');
    if (now.teachesSubject) others.push('SUBJECT_TEACHER');
    return { primary, secondary: others };
  }
  if (!now.classTeacher) return { primary: 'SUBJECT_TEACHER', secondary: others };
  return { primary: 'CLASS_TEACHER', secondary: now.teachesSubject ? [...others, 'SUBJECT_TEACHER'] : others };
}

/**
 * Every way of adding staff goes through this check: the form, the CSV import, invite links and approvals.
 * Otherwise someone who may only add staff could hand out roles with more power than their own.
 */
export function assertMayGiveRoles(giver: RoleGiver, primary: Role, secondary: readonly Role[] = []): void {
  const extra = secondary.filter((role) => role !== primary);
  if (extra.some((role) => !isTeacherRole(role) && !isCoordinatorRole(role))) {
    throw new BadRequestError('Only teacher and coordinator roles can be added as a second role');
  }
  if (extra.some(isCoordinatorRole) && !canHaveExtraRoles(primary)) {
    throw new BadRequestError('Only teachers and coordinators can have an extra coordinator role');
  }
  if (giver.effectiveRoles.includes('SCHOOL_ADMIN')) return;
  if (primary === 'SCHOOL_ADMIN' || primary === 'SUB_ADMIN') {
    throw new ForbiddenError('Only the School Admin can add a School Admin or Sub Admin');
  }
  if (
    [primary, ...extra].some(isCoordinatorRole) &&
    !hasPermission(giver.effectiveRoles, 'staff:roles:manage', giver.departmentPermissions ?? [])
  ) {
    throw new ForbiddenError('You need the "Manage Teacher Roles" permission to add a coordinator');
  }
}

/** Class teachers and subject teachers of these classes. Read it before deleting a class. */
export async function staffOfClasses(db: TenantDb, where: SQL): Promise<string[]> {
  const rows = await db
    .select({ classTeacher: classes.classTeacherStaffId, subjectTeacher: subjectTeacherAssignments.staffId })
    .from(classes)
    .leftJoin(subjectTeacherAssignments, eq(subjectTeacherAssignments.classId, classes.id))
    .where(where);
  return [...new Set(rows.flatMap((r) => [r.classTeacher, r.subjectTeacher]))].filter((id) => id !== null);
}

async function readAssignments(db: TenantDb, staffIds: string[]) {
  const leads = await db
    .selectDistinct({ staffId: classes.classTeacherStaffId })
    .from(classes)
    .where(inArray(classes.classTeacherStaffId, staffIds));
  const teaches = await db
    .selectDistinct({ staffId: subjectTeacherAssignments.staffId })
    .from(subjectTeacherAssignments)
    .where(inArray(subjectTeacherAssignments.staffId, staffIds));
  return {
    classTeachers: new Set(leads.map((r) => r.staffId)),
    subjectTeachers: new Set(teaches.map((r) => r.staffId)),
  };
}

/**
 * Gives these staff the teacher roles that match their assignments. Call it after changing assignments.
 * `addOnly` never takes a role away; it is for bringing existing staff up to date.
 */
export async function syncTeacherRoles(
  db: TenantDb,
  tenantId: string,
  staffIds: Array<string | null | undefined>,
  addOnly = false,
): Promise<Array<{ staffId: string; added: Role[] }>> {
  const ids = [...new Set(staffIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return [];
  // The lock makes a second change to the same teacher wait, so it sees the first one's assignments.
  const staff = await db
    .select({ id: staffProfiles.id, authUserId: staffProfiles.authUserId, primaryRole: staffProfiles.primaryRole })
    .from(staffProfiles)
    .where(inArray(staffProfiles.id, ids))
    .orderBy(asc(staffProfiles.id))
    .for('update');
  if (staff.length === 0) return [];
  const { classTeachers, subjectTeachers } = await readAssignments(db, ids);
  const loginIds = staff.flatMap((s) => s.authUserId ?? []);
  const accounts = loginIds.length
    ? await db
        .select({ id: authUsers.id, role: authUsers.role, secondaryRoles: authUsers.secondaryRoles })
        .from(authUsers)
        .where(and(inArray(authUsers.id, loginIds), eq(authUsers.tenantId, tenantId)))
    : [];

  const changed: Array<{ staffId: string; added: Role[] }> = [];
  for (const person of staff) {
    const account = accounts.find((a) => a.id === person.authUserId);
    const primary = person.primaryRole as Role;
    const before = (account?.secondaryRoles ?? []) as Role[];
    const now = { classTeacher: classTeachers.has(person.id), teachesSubject: subjectTeachers.has(person.id) };
    let next = rolesForAssignments(primary, before, now);
    if (addOnly) {
      next = { primary, secondary: [...new Set([...before, next.primary, ...next.secondary])].filter((r) => r !== primary) };
      // A teacher without any assignment yet keeps the role they were added with.
      if (!now.classTeacher && !now.teachesSubject) continue;
    }
    if (next.primary !== primary) {
      await db
        .update(staffProfiles)
        .set({ primaryRole: next.primary, updatedAt: new Date() })
        .where(eq(staffProfiles.id, person.id));
    }
    if (!account) continue;
    const had = new Set<Role>([account.role, ...before]);
    const has = new Set<Role>([next.primary, ...next.secondary]);
    if (account.role === next.primary && had.size === has.size && [...has].every((r) => had.has(r))) continue;
    await db
      .update(authUsers)
      .set({ role: next.primary, secondaryRoles: next.secondary, updatedAt: new Date() })
      .where(eq(authUsers.id, account.id));
    changed.push({ staffId: person.id, added: [...has].filter((r) => !had.has(r)) });
  }
  return changed;
}

async function loadPerson(db: TenantDb, tenant: TenantContext, staffId: string) {
  const [person] = await db
    .select({
      fullName: staffProfiles.fullName,
      primaryRole: staffProfiles.primaryRole,
      authUserId: staffProfiles.authUserId,
    })
    .from(staffProfiles)
    .where(eq(staffProfiles.id, staffId))
    .for('update');
  if (!person) throw new NotFoundError('Staff member not found');
  const [account] = person.authUserId
    ? await db
        .select({ id: authUsers.id, secondaryRoles: authUsers.secondaryRoles })
        .from(authUsers)
        .where(and(eq(authUsers.id, person.authUserId), eq(authUsers.tenantId, tenant.id)))
    : [];
  return { ...person, primaryRole: person.primaryRole as Role, account };
}

function lockedReason(
  person: Awaited<ReturnType<typeof loadPerson>>,
  viewerUserId: string,
): StaffRoles['locked'] {
  if (person.authUserId === viewerUserId) return 'own_roles';
  if (!canHaveExtraRoles(person.primaryRole)) return 'other_role';
  return person.account ? null : 'no_login';
}

export async function loadStaffRoles(
  db: TenantDb,
  tenant: TenantContext,
  staffId: string,
  viewerUserId: string,
): Promise<StaffRoles> {
  const person = await loadPerson(db, tenant, staffId);
  const teaches = await db
    .select({ gradeName: classes.gradeName, section: classes.section, subjectName: subjects.name })
    .from(subjectTeacherAssignments)
    .innerJoin(classes, eq(classes.id, subjectTeacherAssignments.classId))
    .innerJoin(subjects, eq(subjects.id, subjectTeacherAssignments.subjectId))
    .where(eq(subjectTeacherAssignments.staffId, staffId))
    .orderBy(asc(subjects.name), asc(classes.displayOrder), asc(classes.gradeName), asc(classes.section));
  const leads = await db
    .select({ gradeName: classes.gradeName, section: classes.section })
    .from(classes)
    .where(eq(classes.classTeacherStaffId, staffId));
  const logs = await db
    .select({
      changedAt: tenantAuditLogs.createdAt,
      changedBy: staffProfiles.fullName,
      metadata: tenantAuditLogs.metadata,
    })
    .from(tenantAuditLogs)
    .leftJoin(staffProfiles, eq(staffProfiles.authUserId, tenantAuditLogs.actorId))
    .where(and(eq(tenantAuditLogs.entityType, 'staff_roles'), eq(tenantAuditLogs.entityId, staffId)))
    .orderBy(desc(tenantAuditLogs.createdAt))
    .limit(5);
  return {
    staffId,
    fullName: person.fullName,
    primaryRole: person.primaryRole,
    extraRoles: (person.account?.secondaryRoles ?? []).filter(isCoordinatorRole),
    teaches: teaches.map((t) => ({ className: `${t.gradeName}-${t.section}`, subjectName: t.subjectName })),
    classTeacherOf: leads.map((c) => `${c.gradeName}-${c.section}`),
    locked: lockedReason(person, viewerUserId),
    history: logs.map(({ changedAt, changedBy, metadata }) => ({
      changedAt,
      changedBy: changedBy ?? 'School Admin',
      added: (metadata.added ?? []) as Role[],
      removed: (metadata.removed ?? []) as Role[],
    })),
  };
}

/** Switches the coordinator roles of one person on or off. The route checks who may do this. */
export async function setExtraRoles(
  db: TenantDb,
  tenant: TenantContext,
  staffId: string,
  wanted: readonly CoordinatorRole[],
  actor: { userId: string; role: Role },
): Promise<void> {
  const person = await loadPerson(db, tenant, staffId);
  const locked = lockedReason(person, actor.userId);
  if (locked === 'own_roles') throw new ForbiddenError('You cannot change your own roles');
  if (locked === 'other_role') throw new BadRequestError('Only teachers and coordinators can have extra roles');
  if (locked === 'no_login') throw new BadRequestError('This person has no login account yet');

  const before = person.account!.secondaryRoles as Role[];
  const extras = [...new Set(wanted)].filter((role) => role !== person.primaryRole);
  const next: Role[] = [...before.filter((role) => !isCoordinatorRole(role)), ...extras];
  const added = next.filter((role) => !before.includes(role));
  const removed = before.filter((role) => !next.includes(role));
  if (added.length + removed.length === 0) return;
  await db
    .update(authUsers)
    .set({ secondaryRoles: next, updatedAt: new Date() })
    .where(eq(authUsers.id, person.account!.id));
  await db.insert(tenantAuditLogs).values({
    actorId: actor.userId,
    actorRole: actor.role,
    action: 'staff.extra_roles.changed',
    entityType: 'staff_roles',
    entityId: staffId,
    metadata: { added, removed },
  });
}
