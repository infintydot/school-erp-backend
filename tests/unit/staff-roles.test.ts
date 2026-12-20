import { describe, expect, it } from 'vitest';
import type { Role } from '../../src/auth/roles.js';
import { assertMayGiveRoles, rolesForAssignments } from '../../src/modules/school-master/staff-roles.js';

const now = (classTeacher: boolean, teachesSubject: boolean) => ({ classTeacher, teachesSubject });

describe('teacher roles follow the assignments', () => {
  it.each<[string, Role, Role[], ReturnType<typeof now>, Role, Role[]]>([
    ['given a class as well', 'SUBJECT_TEACHER', [], now(true, true), 'CLASS_TEACHER', ['SUBJECT_TEACHER']],
    ['only a class', 'SUBJECT_TEACHER', [], now(true, false), 'CLASS_TEACHER', []],
    ['class taken away', 'CLASS_TEACHER', ['SUBJECT_TEACHER'], now(false, true), 'SUBJECT_TEACHER', []],
    ['nothing left', 'CLASS_TEACHER', [], now(false, false), 'SUBJECT_TEACHER', []],
    ['keeps an extra role', 'CLASS_TEACHER', ['EXAM_COORDINATOR'], now(false, true), 'SUBJECT_TEACHER', ['EXAM_COORDINATOR']],
    ['coordinator starts teaching', 'EXAM_COORDINATOR', [], now(false, true), 'EXAM_COORDINATOR', ['SUBJECT_TEACHER']],
    ['coordinator stops teaching', 'EXAM_COORDINATOR', ['SUBJECT_TEACHER'], now(false, false), 'EXAM_COORDINATOR', []],
  ])('%s', (_name, primary, secondary, assignments, nextPrimary, nextSecondary) => {
    expect(rolesForAssignments(primary, secondary, assignments)).toEqual({ primary: nextPrimary, secondary: nextSecondary });
  });
});

describe('who may give roles when adding staff', () => {
  const admin = { effectiveRoles: ['SCHOOL_ADMIN' as const] };
  const hr = { effectiveRoles: ['HR' as const] };
  const subAdmin = (...departmentPermissions: string[]) => ({ effectiveRoles: ['SUB_ADMIN' as const], departmentPermissions });

  it('lets everyone who adds staff add teachers', () => {
    for (const giver of [admin, hr, subAdmin('teachers')]) {
      expect(() => assertMayGiveRoles(giver, 'CLASS_TEACHER', ['SUBJECT_TEACHER'])).not.toThrow();
    }
  });

  it('keeps coordinator roles for the School Admin and sub admins with the permission', () => {
    for (const [primary, secondary] of [['EXAM_COORDINATOR', []], ['SUBJECT_TEACHER', ['EXAM_COORDINATOR']]] as const) {
      expect(() => assertMayGiveRoles(admin, primary, secondary)).not.toThrow();
      expect(() => assertMayGiveRoles(subAdmin('teachers', 'staff:roles:manage'), primary, secondary)).not.toThrow();
      expect(() => assertMayGiveRoles(subAdmin('teachers', 'exams', 'hr'), primary, secondary)).toThrow(/permission/);
      expect(() => assertMayGiveRoles(hr, primary, secondary)).toThrow(/permission/);
    }
  });

  it('lets only the School Admin add admins, and never mixes finance or admin roles in', () => {
    for (const role of ['SCHOOL_ADMIN', 'SUB_ADMIN'] as const) {
      expect(() => assertMayGiveRoles(subAdmin('teachers', 'staff:roles:manage'), role)).toThrow(/Only the School Admin/);
      expect(() => assertMayGiveRoles(admin, role)).not.toThrow();
    }
    expect(() => assertMayGiveRoles(admin, 'SUBJECT_TEACHER', ['ACCOUNTS_STAFF'])).toThrow(/Only teacher and coordinator/);
    expect(() => assertMayGiveRoles(admin, 'ACCOUNTS_STAFF', ['EXAM_COORDINATOR'])).toThrow(/Only teachers and coordinators/);
  });
});
