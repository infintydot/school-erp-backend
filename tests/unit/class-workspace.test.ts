import { describe, expect, it } from 'vitest';
import type { Role } from '../../src/auth/roles.js';
import { hasPermission } from '../../src/auth/roles.js';
import { attendanceRight, dayOfWeekOf, seesOnlyOwnStudents } from '../../src/modules/teachers/class-workspace.js';

describe('who takes attendance', () => {
  it('gives it to the first-period teacher', () => {
    expect(attendanceRight({ userId: 'a', takerUserId: 'a', isClassTeacher: false })).toEqual({ canMark: true, isBackup: false });
    expect(attendanceRight({ userId: 'a', takerUserId: 'a', isClassTeacher: true })).toEqual({ canMark: true, isBackup: false });
  });

  it('lets the class teacher stand in, also on a day without a timetable', () => {
    expect(attendanceRight({ userId: 'ct', takerUserId: 'a', isClassTeacher: true })).toEqual({ canMark: true, isBackup: true });
    expect(attendanceRight({ userId: 'ct', takerUserId: null, isClassTeacher: true })).toEqual({ canMark: true, isBackup: true });
  });

  it('refuses every other teacher', () => {
    expect(attendanceRight({ userId: 'b', takerUserId: 'a', isClassTeacher: false }).canMark).toBe(false);
    expect(attendanceRight({ userId: 'b', takerUserId: null, isClassTeacher: false }).canMark).toBe(false);
  });

  it('lets subject teachers reach the attendance check', () => {
    expect(hasPermission(['SUBJECT_TEACHER'], 'attendance:mark', [])).toBe(true);
  });
});

describe('dayOfWeekOf', () => {
  it('counts Monday as 1 and Sunday as 7', () => {
    expect(dayOfWeekOf('2026-12-14')).toBe(1);
    expect(dayOfWeekOf('2026-12-19')).toBe(6);
    expect(dayOfWeekOf('2026-12-20')).toBe(7);
  });

  it('rejects dates that do not exist', () => {
    expect(() => dayOfWeekOf('2026-02-30')).toThrow();
    expect(() => dayOfWeekOf('2026-13-01')).toThrow();
  });
});

describe('seesOnlyOwnStudents', () => {
  const sees = (effectiveRoles: Role[], departmentPermissions?: string[]) =>
    seesOnlyOwnStudents({ userId: 'u', effectiveRoles, departmentPermissions });

  it('limits class and subject teachers, but not school-wide staff', () => {
    expect(sees(['SUBJECT_TEACHER'])).toBe(true);
    expect(sees(['CLASS_TEACHER', 'SUBJECT_TEACHER'])).toBe(true);
    expect(sees(['CLASS_TEACHER', 'PARENT'])).toBe(true);
    expect(sees(['SCHOOL_ADMIN'])).toBe(false);
    expect(sees(['SUBJECT_TEACHER', 'EXAM_COORDINATOR'])).toBe(false);
    expect(sees(['SUBJECT_TEACHER'], ['directory'])).toBe(false);
  });
});
