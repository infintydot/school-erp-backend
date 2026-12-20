import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgSchoolMasterService } from '../../src/modules/school-master/school-master.service.js';
import type { PgTeachersService } from '../../src/modules/teachers/teachers.service.js';
import type { PgTimetableService } from '../../src/modules/timetable/timetable.service.js';
import type { TeachersActor } from '../../src/modules/teachers/teaching-access.js';
import { dropTestSchema, ensureAuthUsers, openTestDatabase } from '../helpers/test-database.js';

/** Attendance ownership and class access on a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_classtest_${Date.now()}`;
const MONDAY = '2026-07-13';
const SUNDAY = '2026-07-12';

const tenant: TenantContext = {
  id: '44444444-4444-4444-8444-444444444444',
  slug: 'classtest',
  schemaName: SCHEMA,
  name: 'Class Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};
const actor = (userId: string, ...effectiveRoles: Role[]): TeachersActor => ({ userId, effectiveRoles });
const science = actor('u-science', 'SUBJECT_TEACHER');
const maths = actor('u-maths', 'SUBJECT_TEACHER');
const classTeacher = actor('u-ct', 'CLASS_TEACHER');
const admin = actor('u-admin', 'SCHOOL_ADMIN');

describe.skipIf(!TEST_DATABASE_URL)('Class workspace on PostgreSQL', () => {
  let sql: pg.Pool;
  let service: PgTeachersService;
  let master: PgSchoolMasterService;
  let timetable: PgTimetableService;
  let closePools: () => Promise<void>;
  const id: Record<string, string> = {};
  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;
  const mark = (by: TeachersActor, date: string, studentId = id.asha!) =>
    service.markBulkAttendance(
      tenant,
      { classId: id.classA!, attendanceDate: date, entries: [{ studentId, status: 'absent' }] },
      by,
    );

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';
    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const teachers = await import('../../src/modules/teachers/teachers.service.js');
    const masterModule = await import('../../src/modules/school-master/school-master.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    service = new teachers.PgTeachersService();
    master = new masterModule.PgSchoolMasterService();
    timetable = new (await import('../../src/modules/timetable/timetable.service.js')).PgTimetableService();
    sql = openTestDatabase(TEST_DATABASE_URL!, SCHEMA);
    await ensureAuthUsers(sql);

    id.year = await insert(`INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026', '2026-06-01', '2027-05-01', true)`);
    for (const key of ['science', 'maths', 'ct']) {
      id[key] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $2, $3, 'Teacher', $4)`,
        [`u-${key}`, key, `${key}@school.test`, key === 'ct' ? 'CLASS_TEACHER' : 'SUBJECT_TEACHER'],
      );
    }
    for (const section of ['A', 'B']) {
      id[`class${section}`] = await insert(
        `INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', $2)`,
        [id.year, section],
      );
    }
    await sql.query(`UPDATE classes SET class_teacher_staff_id = $1 WHERE id = $2`, [id.ct, id.classA]);
    id.sci = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'Science')`);
    id.mat = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'Maths')`);
    for (const [cls, subject, staff] of [
      [id.classA, id.sci, id.science],
      [id.classA, id.mat, id.maths],
      [id.classB, id.mat, id.maths],
    ]) {
      await sql.query(
        `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
        [id.year, cls, subject, staff],
      );
    }
    for (const [period, subject, staff, start, end] of [
      [1, id.sci, id.science, '09:00', '10:00'],
      [2, id.mat, id.maths, '10:00', '11:00'],
    ]) {
      await sql.query(
        `INSERT INTO timetable_slots (academic_year_id, class_id, subject_id, staff_id, day_of_week, period_number, start_time, end_time)
         VALUES ($1, $2, $3, $4, 1, $5, $6, $7)`,
        [id.year, id.classA, subject, staff, period, start, end],
      );
    }
    for (const [key, cls] of [['asha', id.classA], ['bala', id.classB]] as const) {
      id[key] = await insert(
        `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, roll_number, parent_name, parent_phone)
         VALUES ($1, $2, $2, $3, '1', 'Parent', '9999999999')`,
        [`u-${key}`, key, cls],
      );
    }
  });

  afterAll(async () => {
    await sql?.end();
    await closePools?.();
    await dropTestSchema(TEST_DATABASE_URL!, SCHEMA);
  });

  it('lets the first-period teacher mark, the class teacher stand in, and nobody else', async () => {
    await expect(mark(maths, MONDAY)).rejects.toMatchObject({ statusCode: 403 });
    await mark(science, MONDAY);
    const sheet = await service.getAttendanceSheet(tenant, id.classA!, MONDAY, science);
    expect(sheet).toMatchObject({ className: '10-A', canMark: true, isBackup: false, marked: true });
    expect(sheet.taker).toMatchObject({ name: 'science', periodNumber: 1 });
    expect(sheet.students).toEqual([expect.objectContaining({ fullName: 'asha', status: 'absent' })]);
    expect(await service.getAttendanceSheet(tenant, id.classA!, MONDAY, maths)).toMatchObject({ canMark: false });
    expect(await service.getAttendanceSheet(tenant, id.classA!, MONDAY, classTeacher)).toMatchObject({ canMark: true, isBackup: true });
    await mark(classTeacher, MONDAY);
  });

  it('shows the saved register to the class\u2019s own teachers and the admin only', async () => {
    expect(await service.getClassAttendance(tenant, id.classA!, MONDAY, maths)).toHaveLength(1);
    expect(await service.getClassAttendance(tenant, id.classB!, MONDAY, admin)).toEqual([]);
    await expect(service.getClassAttendance(tenant, id.classB!, MONDAY, science)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.getClassAttendance(tenant, id.classB!, MONDAY, classTeacher)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('leaves a day without a timetable to the class teacher', async () => {
    // The class teacher of 10-A has no rights in 10-B.
    await expect(
      service.getAttendanceSheet(tenant, id.classB!, SUNDAY, classTeacher),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(mark(science, SUNDAY)).rejects.toMatchObject({ statusCode: 403 });
    await mark(classTeacher, SUNDAY);
  });

  it('rejects future dates and students of another class', async () => {
    await expect(mark(classTeacher, '2099-01-05')).rejects.toMatchObject({ statusCode: 400 });
    await expect(mark(science, MONDAY, id.bala!)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('opens only the class and subject a teacher has', async () => {
    const day = await service.getTeachingDay(tenant, maths);
    expect(day.classes.map((c) => `${c.className} ${c.subjectName} ${c.studentCount}`)).toEqual(['10-A Maths 1', '10-B Maths 1']);
    const roster = await service.getTeachingRoster(tenant, id.classA!, id.sci!, science);
    expect(roster.students.map((s) => s.fullName)).toEqual(['asha']);
    await expect(service.getTeachingRoster(tenant, id.classA!, id.mat!, science)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.getAttendanceSheet(tenant, id.classB!, MONDAY, science)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('hands a lesson and its attendance to the cover teacher only while the teacher is away', async () => {
    const monday = new Date();
    monday.setUTCDate(monday.getUTCDate() + (((8 - monday.getUTCDay()) % 7) || 7)); // the next Monday, never today
    const date = monday.toISOString().slice(0, 10);
    const target = { date, classId: id.classA!, periodNumber: 1 };
    const sheet = (by: TeachersActor) => service.getAttendanceSheet(tenant, id.classA!, date, by);
    await expect(timetable.assignCover(tenant, target, id.maths!, admin)).rejects.toMatchObject({ statusCode: 409 }); // not away

    const leave = await insert(
      `INSERT INTO staff_leave_requests (staff_id, leave_type, start_date, end_date, days_count, reason, status)
       VALUES ($1, 'sick', $2, $2, 1, 'Fever', 'approved')`,
      [id.science, date],
    );
    const before = await timetable.getCoverBoard(tenant, date);
    expect(before.needsCover).toEqual([{ date, count: 1 }]);
    expect(before.teachers).toMatchObject([{ name: 'science', reason: 'leave', lessons: [{ className: '10-A', takesAttendance: true, cover: null }] }]);
    // Both know the class; the class teacher has no lessons that day, so they come first.
    expect(before.teachers[0]!.lessons[0]!.candidates.map((c) => `${c.name} ${c.teachesClass} ${c.lessonsThatDay}`)).toEqual(['ct true 0', 'maths true 1']);

    await timetable.assignCover(tenant, target, id.maths!, admin);
    const board = await timetable.getCoverBoard(tenant, date);
    expect(board.needsCover).toEqual([]);
    expect(board.teachers[0]!.lessons[0]!.cover).toEqual({ staffId: id.maths, name: 'maths', problem: null });
    expect(await sheet(maths)).toMatchObject({ canMark: true, isBackup: false, taker: { name: 'maths', coverFor: 'science' } });
    expect(await sheet(science)).toMatchObject({ canMark: false });
    expect(await sheet(classTeacher)).toMatchObject({ canMark: true, isBackup: true });
    expect((await service.getTeachingDay(tenant, maths)).upcomingCovers).toMatchObject([{ date, className: '10-A', coverFor: 'science' }]);

    // The chosen teacher falls ill too.
    await sql.query(
      `INSERT INTO staff_attendance (staff_id, attendance_date, status, marked_by_user_id) VALUES ($1, $2, 'absent', 'u-admin')`,
      [id.maths, date],
    );
    const ill = (await timetable.getCoverBoard(tenant, date)).teachers.find((t) => t.name === 'science')!;
    expect(ill.lessons[0]!.cover!.problem).toBe('maths is not available that day');
    await expect(timetable.assignCover(tenant, target, id.maths!, admin)).rejects.toMatchObject({ statusCode: 409 });
    await sql.query('DELETE FROM staff_attendance');

    // Withdrawn leave gives the lesson back without anyone removing the cover.
    await sql.query(`UPDATE staff_leave_requests SET status = 'rejected' WHERE id = $1`, [leave]);
    expect((await timetable.getCoverBoard(tenant, date)).teachers).toEqual([]);
    expect(await sheet(science)).toMatchObject({ canMark: true, taker: { name: 'science', coverFor: null } });
    expect(await sheet(maths)).toMatchObject({ canMark: false });
    expect((await service.getTeachingDay(tenant, maths)).upcomingCovers).toEqual([]);
  });

  it('never gives one teacher two lessons at the same time, and keeps past days as they were', async () => {
    const PAST = '2026-07-20';
    await sql.query(
      `INSERT INTO staff_attendance (staff_id, attendance_date, status, marked_by_user_id) VALUES ($1, $2, 'on_leave', 'u-admin')`,
      [id.science, PAST],
    );
    await expect(
      timetable.assignCover(tenant, { date: PAST, classId: id.classA!, periodNumber: 1 }, id.maths!, admin),
    ).rejects.toMatchObject({ statusCode: 400 });
    await sql.query(
      `INSERT INTO lesson_covers (cover_date, class_id, period_number, absent_staff_id, cover_staff_id, assigned_by_auth_user_id)
       VALUES ($1, $2, 1, $3, $4, 'u-admin')`,
      [PAST, id.classA, id.science, id.maths],
    );
    await expect(mark(science, PAST)).rejects.toMatchObject({ statusCode: 403 });
    await mark(maths, PAST);
    // Maths now teaches 10-B in period 1 as well, which the board reports and the list of free teachers respects.
    await sql.query(
      `INSERT INTO timetable_slots (academic_year_id, class_id, subject_id, staff_id, day_of_week, period_number, start_time, end_time)
       VALUES ($1, $2, $3, $4, 1, 1, '09:30', '10:00')`,
      [id.year, id.classB, id.mat, id.maths],
    );
    const lesson = (await timetable.getCoverBoard(tenant, PAST)).teachers[0]!.lessons[0]!;
    expect(lesson.cover!.problem).toBe('maths has 10-B at this time');
    expect(lesson.candidates.map((c) => c.name)).toEqual(['ct']);
  });

  it('lists only students of the teacher\u2019s own classes, and everyone for the admin', async () => {
    const names = async (by: TeachersActor) =>
      (await master.listStudents(tenant, { page: 1, limit: 50 } as never, by)).items.map((s) => s.fullName).sort();
    expect(await names(science)).toEqual(['asha']);
    expect(await names(maths)).toEqual(['asha', 'bala']);
    expect(await names(classTeacher)).toEqual(['asha']);
    expect(await names(admin)).toEqual(['asha', 'bala']);
    await expect(master.getStudentById(tenant, id.bala!, science)).rejects.toMatchObject({ statusCode: 404 });
  });
});
