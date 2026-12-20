export const ROLES = [
  'SUPER_ADMIN',
  'SCHOOL_ADMIN',
  'SUB_ADMIN',
  'HR',
  'ACADEMIC_COORDINATOR',
  'EXAM_COORDINATOR',
  'ACCOUNTS_STAFF',
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
  'PARENT',
  'VAN_DRIVER',
] as const;

export type Role = (typeof ROLES)[number];

export const STAFF_ROLES = [
  'SCHOOL_ADMIN',
  'SUB_ADMIN',
  'HR',
  'ACADEMIC_COORDINATOR',
  'EXAM_COORDINATOR',
  'ACCOUNTS_STAFF',
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'VAN_DRIVER',
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Granular department categories that School Admin can assign to a Sub Admin
 * (while creating or editing a Sub Admin).
 */
export const DEPARTMENT_KEYS = [
  'accounts',
  'transport',
  'teachers',
  'academics',
  'exams',
  'hr',
  'expenses',
  'announcements',
  'directory',
] as const;

export type DepartmentKey = (typeof DEPARTMENT_KEYS)[number];

export const PERMISSIONS = [
  // Tier 1: Super Admin
  'saas:tenants:manage',
  'saas:subscriptions:manage',
  'saas:features:manage',
  'saas:audit:read',

  // Tier 2: School Management & Departments
  'school:dashboard:read',
  'school:master:manage',
  'school:academics:manage',
  'school:teachers:manage',
  // Switches coordinator roles on and off. Part of no department: the School Admin grants it on purpose.
  'staff:roles:manage',
  'school:students:manage',
  'school:hr:manage',
  'school:expenses:manage',
  'school:inventory:manage',
  'school:transport:manage',
  'school:announcements:manage',
  'timetable:manage',
  'exams:manage',

  // Exclusive Finance / Fees (STRICTLY HIDDEN FROM TEACHERS, STUDENTS & NON-FINANCE STAFF)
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
  'ai_knowledge:manage',
  'ai_insights:read',
  'ai_usage:read',
  'ai_controls:manage',

  // Tier 3C: Student
  'homework:read',
  'homework:submit',
  'doubts:create',
  'ai_notes:read',
  'library:read',

  // Tier 3D: Parent
  'pta:book',
  'bus:track_live',

  // Tier 3E: Van Driver
  'transport:driver:self',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Bias-Free Policy: Teachers, Students, and non-finance academic/transport/HR roles
 * must NEVER see student fee data. Checked explicitly by `requireFeeAccess`.
 */
export const FEE_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>([
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
  'VAN_DRIVER',
  'ACADEMIC_COORDINATOR',
  'EXAM_COORDINATOR',
  'HR',
]);

export const DEPARTMENT_PERMISSIONS: Readonly<Record<DepartmentKey, readonly Permission[]>> = {
  accounts: [
    'fees:manage',
    'fees:reminders:manage',
    'school:expenses:manage',
    'school:inventory:manage',
    'class:roster:read',
  ],
  transport: [
    'school:transport:manage',
    'bus:track_live',
    'class:roster:read',
  ],
  teachers: [
    'school:teachers:manage',
    'class:roster:read',
    'attendance:read',
    'marks:read',
    'bucketing:read',
    'syllabus:manage',
  ],
  academics: [
    'school:academics:manage',
    'timetable:manage',
    'syllabus:manage',
    'class:roster:read',
    'attendance:read',
    'marks:read',
  ],
  exams: [
    'exams:manage',
    'marks:enter',
    'marks:read',
    'bucketing:read',
    'class:roster:read',
  ],
  hr: [
    'school:hr:manage',
    'class:roster:read',
  ],
  expenses: [
    'school:expenses:manage',
    'school:inventory:manage',
  ],
  announcements: [
    'school:announcements:manage',
  ],
  directory: [
    'school:students:manage',
    'school:teachers:manage',
    'class:roster:read',
  ],
};

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  SUPER_ADMIN: [
    'saas:tenants:manage',
    'saas:subscriptions:manage',
    'saas:features:manage',
    'saas:audit:read',
  ],
  SCHOOL_ADMIN: [
    'ai_knowledge:manage',
    'ai_insights:read',
    'ai_usage:read',
    'ai_controls:manage',
    'school:dashboard:read',
    'school:master:manage',
    'school:academics:manage',
    'school:teachers:manage',
    'staff:roles:manage',
    'school:students:manage',
    'school:hr:manage',
    'school:expenses:manage',
    'school:inventory:manage',
    'school:transport:manage',
    'school:announcements:manage',
    'timetable:manage',
    'exams:manage',
    'fees:manage',
    'fees:reminders:manage',
    'class:roster:read',
    'attendance:read',
    'marks:enter',
    'marks:read',
    'bucketing:read',
    'syllabus:manage',
    'bus:track_live',
  ],
  SUB_ADMIN: [
    'school:dashboard:read',
  ],
  HR: [
    'school:hr:manage',
    'class:roster:read',
  ],
  ACADEMIC_COORDINATOR: [
    'school:academics:manage',
    'timetable:manage',
    'syllabus:manage',
    'class:roster:read',
    'attendance:read',
    'marks:read',
  ],
  EXAM_COORDINATOR: [
    'exams:manage',
    'marks:enter',
    'marks:read',
    'bucketing:read',
    'class:roster:read',
  ],
  ACCOUNTS_STAFF: [
    'fees:manage',
    'fees:reminders:manage',
    'school:expenses:manage',
    'school:inventory:manage',
    'class:roster:read',
  ],
  CLASS_TEACHER: [
    'class:roster:read',
    'attendance:mark',
    'attendance:read',
    'behavior:rate',
    'parent_broadcast:send',
    'pta:manage',
    'timetable:manage',
    // Own class only: teaching-access.ts checks who teaches what.
    'marks:enter',
    'marks:read',
    'bucketing:read',
    // Own class only: ai-controls.ts checks who the class teacher is.
    'ai_controls:manage',
  ],
  SUBJECT_TEACHER: [
    'class:roster:read',
    // First period of the day only: class-workspace.ts checks the timetable.
    'attendance:mark',
    'marks:enter',
    'marks:read',
    'bucketing:read',
    'ai_paper:generate',
    'doubts:resolve',
    'syllabus:manage',
    'ai_knowledge:manage',
    'ai_insights:read',
    'ai_usage:read',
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
  VAN_DRIVER: [
    'transport:driver:self',
    'bus:track_live',
  ],
};

export function isValidRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function isValidDepartmentKey(value: string): value is DepartmentKey {
  return (DEPARTMENT_KEYS as readonly string[]).includes(value);
}

export function isValidPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export function isValidSubAdminGrant(value: string): value is DepartmentKey | Permission {
  return isValidDepartmentKey(value) || isValidPermission(value);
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

export function getEffectivePermissions(
  roles: readonly Role[],
  departmentPermissions: readonly string[] = [],
): Permission[] {
  const permSet = new Set<Permission>();
  for (const role of roles) {
    for (const perm of ROLE_PERMISSIONS[role]) {
      permSet.add(perm);
    }
  }
  if (roles.includes('SUB_ADMIN')) {
    for (const grant of departmentPermissions) {
      if (isValidDepartmentKey(grant)) {
        for (const perm of DEPARTMENT_PERMISSIONS[grant]) {
          permSet.add(perm);
        }
      } else if (isValidPermission(grant)) {
        permSet.add(grant);
      }
    }
  }
  return Array.from(permSet);
}

export function hasAnyRole(userRoles: readonly Role[], allowedRoles: readonly Role[]): boolean {
  return userRoles.some((r) => allowedRoles.includes(r));
}

export function hasPermission(
  userRoles: readonly Role[],
  permission: Permission,
  departmentPermissions: readonly string[] = [],
): boolean {
  if (userRoles.some((r) => ROLE_PERMISSIONS[r].includes(permission))) {
    return true;
  }
  if (userRoles.includes('SUB_ADMIN')) {
    return departmentPermissions.some(
      (grant) =>
        (isValidDepartmentKey(grant) && DEPARTMENT_PERMISSIONS[grant].includes(permission)) ||
        (isValidPermission(grant) && grant === permission),
    );
  }
  return false;
}

export function hasAnyPermission(
  userRoles: readonly Role[],
  permissions: readonly Permission[],
  departmentPermissions: readonly string[] = [],
): boolean {
  return permissions.some((p) => hasPermission(userRoles, p, departmentPermissions));
}

export function isImportantDeleteAuthorized(
  userRoles: readonly Role[],
  requiredPermissions: readonly Permission[],
  departmentPermissions: readonly string[] = [],
): boolean {
  if (userRoles.includes('SCHOOL_ADMIN')) {
    return true;
  }
  if (userRoles.includes('SUB_ADMIN')) {
    return hasAnyPermission(userRoles, requiredPermissions, departmentPermissions);
  }
  return false;
}
