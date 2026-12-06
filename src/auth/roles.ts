export const ROLES = [
  'SUPER_ADMIN',
  'SCHOOL_ADMIN',
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
  'PARENT',
] as const;

export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  // Tier 1: Super Admin
  'saas:tenants:manage',
  'saas:subscriptions:manage',
  'saas:features:manage',
  'saas:audit:read',

  // Tier 2: School Management
  'school:dashboard:read',
  'school:master:manage',
  'school:hr:manage',
  'school:expenses:manage',
  'school:transport:manage',
  'school:announcements:manage',

  // Exclusive Finance / Fees (STRICTLY HIDDEN FROM TEACHERS & STUDENTS)
  'fees:manage',
  'fees:reminders:manage',
  'fees:pay_own_child',
  'fees:read_own_child',

  // Tier 3A: Class Teacher
  'class:roster:read',
  'attendance:mark',
  'attendance:read',
  'behavior:rate',
  'parent_broadcast:send',
  'pta:manage',

  // Tier 3B: Subject Teacher
  'marks:enter',
  'marks:read',
  'bucketing:read',
  'ai_paper:generate',
  'doubts:resolve',
  'syllabus:manage',

  // Tier 3C: Student
  'homework:read',
  'homework:submit',
  'doubts:create',
  'ai_notes:read',
  'library:read',

  // Tier 3D: Parent
  'pta:book',
  'bus:track_live',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Bias-Free Policy: Teachers and Students must NEVER see fee data.
 * Checked explicitly by `requireFeeAccess` as defense-in-depth.
 */
export const FEE_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>([
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
]);

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  SUPER_ADMIN: [
    'saas:tenants:manage',
    'saas:subscriptions:manage',
    'saas:features:manage',
    'saas:audit:read',
  ],
  SCHOOL_ADMIN: [
    'school:dashboard:read',
    'school:master:manage',
    'school:hr:manage',
    'school:expenses:manage',
    'school:transport:manage',
    'school:announcements:manage',
    'fees:manage',
    'fees:reminders:manage',
    'class:roster:read',
    'attendance:read',
    'marks:read',
    'bucketing:read',
    'syllabus:manage',
    'bus:track_live',
  ],
  CLASS_TEACHER: [
    'class:roster:read',
    'attendance:mark',
    'attendance:read',
    'behavior:rate',
    'parent_broadcast:send',
    'pta:manage',
  ],
  SUBJECT_TEACHER: [
    'class:roster:read',
    'marks:enter',
    'marks:read',
    'bucketing:read',
    'ai_paper:generate',
    'doubts:resolve',
    'syllabus:manage',
  ],
  STUDENT: [
    'attendance:read',
    'marks:read',
    'homework:read',
    'homework:submit',
    'doubts:create',
    'ai_notes:read',
    'library:read',
  ],
  PARENT: [
    'attendance:read',
    'marks:read',
    'fees:pay_own_child',
    'fees:read_own_child',
    'pta:book',
    'bus:track_live',
  ],
};

export function isValidRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/**
 * Merges a user's primary role with any valid secondary roles
 * (e.g. a CLASS_TEACHER who also teaches a subject has SUBJECT_TEACHER).
 */
export function getEffectiveRoles(primaryRole: Role, secondaryRoles: readonly string[] = []): Role[] {
  const roleSet = new Set<Role>([primaryRole]);
  for (const r of secondaryRoles) {
    if (isValidRole(r)) {
      roleSet.add(r);
    }
  }
  return Array.from(roleSet);
}

export function getEffectivePermissions(roles: readonly Role[]): Permission[] {
  const permSet = new Set<Permission>();
  for (const role of roles) {
    for (const perm of ROLE_PERMISSIONS[role]) {
      permSet.add(perm);
    }
  }
  return Array.from(permSet);
}

export function hasAnyRole(userRoles: readonly Role[], allowedRoles: readonly Role[]): boolean {
  return userRoles.some((r) => allowedRoles.includes(r));
}

export function hasPermission(userRoles: readonly Role[], permission: Permission): boolean {
  return userRoles.some((r) => ROLE_PERMISSIONS[r].includes(permission));
}
