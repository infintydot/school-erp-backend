import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgSchoolMasterService } from '../../src/modules/school-master/school-master.service.js';
import type { PgTimetableService } from '../../src/modules/timetable/timetable.service.js';
import { dropTestSchema, ensureAuthUsers, openTestDatabase } from '../helpers/test-database.js';

/** Bell schedules and clash rules on a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_timetabletest_${Date.now()}`;
const tenant: TenantContext = {
  id: '55555555-5555-4555-8555-555555555555',
  slug: 'timetabletest',
  schemaName: SCHEMA,
  name: 'Timetable Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};
const actor = (userId: string, role: Role) => ({ userId, role, effectiveRoles: [role] });
const admin = actor('u-admin', 'SCHOOL_ADMIN');
const bells = (name: string, starts: Array<[string, string]>) => ({
  name,
  workingDays: [1, 2, 3, 4, 5],
  periods: starts.map(([startTime, endTime]) => ({ label: '', startTime, endTime, isBreak: false })),
});

describe.skipIf(!TEST_DATABASE_URL)('Timetable on PostgreSQL', () => {
  let sql: pg.Pool;
  let timetable: PgTimetableService;
  let master: PgSchoolMasterService;
  let closePools: () => Promise<void>;
  const id: Record<string, string> = {};
  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;
  const rawSlot = (cls: string, subject: string, staff: string, period: number, start: string, end: string, room: string | null = null) =>
    insert(
      `INSERT INTO timetable_slots (class_id, subject_id, staff_id, day_of_week, period_number, start_time, end_time, room_number)
       VALUES ($1, $2, $3, 1, $4, $5, $6, $7)`,
      [id[cls], id[subject], id[staff], period, start, end, room],
    );
  const place = (cls: string, day: number, period: number, subject: string, roomNumber?: string, by = admin) =>
    timetable.placeLesson(tenant, id[cls]!, { day, period }, { subjectId: id[subject]!, roomNumber }, by);
  const move = (cls: string, from: [number, number], to: [number, number], by = admin) =>
    timetable.moveLesson(tenant, id[cls]!, { day: from[0], period: from[1] }, { day: to[0], period: to[1] }, by);
  const draft = async (cls: string) => (await timetable.getBoard(tenant, id[cls]!)).lessons;
  const draftCell = async (cls: string, day: number, period: number) =>
    (await draft(cls)).find((l) => l.dayOfWeek === day && l.periodNumber === period);
  const live = (cls: string) => master.getClassTimetable(tenant, id[cls]!);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';
    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const service = await import('../../src/modules/timetable/timetable.service.js');
    const masterModule = await import('../../src/modules/school-master/school-master.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    timetable = new service.PgTimetableService();
    master = new masterModule.PgSchoolMasterService();
    sql = openTestDatabase(TEST_DATABASE_URL!, SCHEMA);
    await ensureAuthUsers(sql);

    // Build the school as it was before version 14, with a double booking in it, then upgrade it.
    await sql.query(`CREATE SCHEMA ${SCHEMA}`);
    await sql.query(`CREATE TABLE _tenant_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    for (const migration of provisioner.TENANT_MIGRATIONS.filter((m) => m.version < 14)) {
      await sql.query(migration.sql);
      await sql.query('INSERT INTO _tenant_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
    }
    id.year = await insert(`INSERT INTO academic_years (name, start_date, end_date) VALUES ('2026', '2026-06-01', '2027-05-01')`);
    for (const key of ['science', 'maths', 'ct', 'newct']) {
      id[key] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $2, $3, 'Teacher', 'CLASS_TEACHER')`,
        [`u-${key}`, key, `${key}@school.test`],
      );
    }
    for (const section of ['A', 'B', 'C', 'D']) {
      id[section] = await insert(
        `INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', $2)`,
        [id.year, section],
      );
    }
    await sql.query(`UPDATE classes SET class_teacher_staff_id = $1 WHERE id = $2`, [id.ct, id.A]);
    id.sci = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'Science')`);
    id.mat = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'Maths')`);
    for (const cls of ['A', 'B', 'C', 'D']) {
      for (const [subject, staff] of [['sci', 'science'], ['mat', 'maths']] as const) {
        id[`${cls}-${subject}`] = await insert(
          `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
          [id.year, id[cls], id[subject], id[staff]],
        );
      }
    }
    await rawSlot('C', 'sci', 'science', 1, '07:00', '07:45', 'Lab 1');
    await rawSlot('D', 'sci', 'science', 1, '07:30', '08:15', ' lab 1');
    await rawSlot('D', 'mat', 'maths', 2, '13:00', '13:45', '');
    await provisioner.runTenantMigrations(SCHEMA);
  });

  afterAll(async () => {
    await sql?.end();
    await closePools?.();
    await dropTestSchema(TEST_DATABASE_URL!, SCHEMA);
  });

  it('keeps and lists double bookings from before the upgrade, and merges room spellings', async () => {
    const { clashes, rooms } = await timetable.getSetup(tenant);
    expect(rooms.map((r) => r.name.toLowerCase())).toEqual(['lab 1']);
    expect(clashes).toHaveLength(1);
    expect(clashes[0]).toMatchObject({ kind: 'teacher', name: 'science', dayOfWeek: 1 });
    expect(await live('D')).toHaveLength(2);
  });

  it('never stores two lessons of one class at the same time', async () => {
    await sql.query('BEGIN');
    await expect(
      sql.query(
        `INSERT INTO timetable_slots (academic_year_id, class_id, subject_id, staff_id, day_of_week, period_number, start_time, end_time)
         VALUES ($1, $2, $3, $4, 1, 5, '13:30', '14:00')`,
        [id.year, id.D, id.sci, id.newct],
      ),
    ).rejects.toMatchObject({ code: '23P01' });
    await sql.query('ROLLBACK');
  });

  it('lets other periods change while an old clash waits, then enforces the rules once it is fixed', async () => {
    const early = await timetable.createSchedule(tenant, bells('Early', [['07:30', '08:15'], ['13:00', '13:45']]));
    await timetable.setClassSchedule(tenant, id.D!, early.id);
    await move('D', [1, 2], [2, 2]);
    expect((await timetable.getSetup(tenant)).clashes).toHaveLength(1);

    await move('D', [1, 1], [3, 1]);
    expect((await timetable.getSetup(tenant)).clashes).toEqual([]);
    await expect(move('D', [3, 1], [1, 1])).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('is already'),
    });
    await timetable.publishDraft(tenant);
    const { rows } = await sql.query('SELECT 1 FROM timetable_slots WHERE legacy_clash');
    expect(rows).toEqual([]);
  });

  it('takes the time from the bell schedule and the teacher from the assignment', async () => {
    await expect(place('A', 1, 1, 'sci')).rejects.toMatchObject({ statusCode: 400 });
    expect((await timetable.getDraftStatus(tenant)).startedAt).toBeNull(); // a refused edit starts no draft
    id.main = (await timetable.createSchedule(tenant, bells('Main', [['09:00', '09:45'], ['09:45', '10:30']]))).id;
    id.junior = (await timetable.createSchedule(tenant, bells('Junior', [['08:30', '09:15'], ['11:00', '11:45']]))).id;
    await expect(timetable.createSchedule(tenant, bells('main', [['09:00', '09:45']]))).rejects.toMatchObject({ statusCode: 409 });
    await timetable.setClassSchedule(tenant, id.A!, id.main!);
    await timetable.setClassSchedule(tenant, id.B!, id.junior!);
    await place('A', 1, 1, 'sci', 'LAB 1');
    expect(await draftCell('A', 1, 1)).toMatchObject({
      staffId: id.science, teacherName: 'science', startTime: '09:00', endTime: '09:45',
    });
    await expect(place('A', 6, 1, 'sci')).rejects.toMatchObject({ statusCode: 400 });
    await expect(place('A', 1, 2, 'sci', 'Nowhere')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('keeps edits in the draft until they are published for everyone at once', async () => {
    expect(await live('A')).toEqual([]);
    expect((await timetable.getDraftStatus(tenant)).changes).toEqual([{ classId: id.A, className: '10-A', count: 1 }]);
    await timetable.publishDraft(tenant);
    expect(await live('A')).toHaveLength(1);
    expect(await live('D')).toHaveLength(2);
    expect(await timetable.getDraftStatus(tenant)).toEqual({ startedAt: null, changes: [] });
    await expect(timetable.publishDraft(tenant)).rejects.toMatchObject({ statusCode: 409 });

    await timetable.removeLesson(tenant, id.A!, { day: 1, period: 1 }, admin);
    expect(await draft('A')).toEqual([]);
    expect(await live('A')).toHaveLength(1);
    await timetable.discardDraft(tenant);
    expect(await draft('A')).toHaveLength(1);
  });

  it('catches clashes between schedules by time, not by period number', async () => {
    await expect(place('B', 1, 1, 'sci')).rejects.toMatchObject({ statusCode: 409 });
    await expect(place('B', 1, 1, 'mat', 'Lab 1')).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining('is already used by 10-A'),
    });
    await place('B', 1, 1, 'mat');
    await place('B', 1, 2, 'sci');
    expect((await timetable.getBoard(tenant, id.A!)).busy).toContainEqual(
      expect.objectContaining({ className: '10-B', staffId: id.science, dayOfWeek: 1, startTime: '11:00' }),
    );
  });

  it('lets only one of two people book the same teacher at the same moment', async () => {
    const results = await Promise.allSettled([place('A', 2, 1, 'sci'), place('B', 2, 1, 'sci')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { statusCode: 409 } });
  });

  it('stops at the weekly number of periods', async () => {
    await timetable.setWeeklyPeriods(tenant, id['A-mat']!, 1);
    await place('A', 3, 1, 'mat');
    await place('A', 3, 1, 'mat', 'Lab 1');
    await expect(place('A', 3, 2, 'mat')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('swaps two lessons and gives each the times of its new period', async () => {
    await place('A', 3, 2, 'sci');
    await move('A', [3, 1], [3, 2]);
    expect(await draftCell('A', 3, 1)).toMatchObject({ subjectId: id.sci, startTime: '09:00' });
    expect(await draftCell('A', 3, 2)).toMatchObject({ subjectId: id.mat, startTime: '09:45', roomNumber: expect.any(String) });
    await expect(move('A', [5, 1], [5, 2])).rejects.toMatchObject({ statusCode: 404 });
    await expect(move('A', [3, 1], [1, 1], actor('u-newct', 'CLASS_TEACHER'))).rejects.toMatchObject({ statusCode: 403 });
  });

  it('moves live and draft lessons with the bells, and refuses bells that would clash or drop a lesson', async () => {
    await timetable.updateSchedule(tenant, id.main!, bells('Main', [['09:15', '09:45'], ['09:45', '10:30']]));
    expect(await draftCell('A', 1, 1)).toMatchObject({ startTime: '09:15' });
    expect(await live('A')).toEqual([expect.objectContaining({ startTime: '09:15' })]);
    await expect(
      timetable.updateSchedule(tenant, id.main!, bells('Main', [['11:00', '11:30'], ['11:30', '12:00']])),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      timetable.updateSchedule(tenant, id.junior!, bells('Junior', [['08:30', '09:15']])),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('period 2') });
    expect(await draftCell('A', 1, 1)).toMatchObject({ startTime: '09:15' });
  });

  it('can shift every period later in one save', async () => {
    await place('A', 4, 1, 'sci');
    await timetable.setWeeklyPeriods(tenant, id['A-mat']!, null);
    await place('A', 4, 2, 'mat');
    await timetable.updateSchedule(tenant, id.main!, bells('Main', [['09:30', '10:00'], ['10:00', '10:45']]));
    expect((await draft('A')).filter((l) => l.dayOfWeek === 4).map((l) => l.startTime)).toEqual(['09:30', '10:00']);
  });

  it('lets a class teacher edit only their own class', async () => {
    const ct = actor('u-ct', 'CLASS_TEACHER');
    await place('A', 5, 1, 'sci', undefined, ct);
    await expect(place('B', 5, 2, 'mat', undefined, ct)).rejects.toMatchObject({ statusCode: 403 });
    for (const stranger of [actor('u-newct', 'CLASS_TEACHER'), actor('u-unknown', 'CLASS_TEACHER')]) {
      await expect(place('A', 5, 2, 'mat', undefined, stranger)).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        timetable.removeLesson(tenant, id.A!, { day: 5, period: 1 }, stranger),
      ).rejects.toMatchObject({ statusCode: 403 });
    }
  });

  it('hands the lessons to a new teacher, live and draft, unless that teacher is busy', async () => {
    const assign = (staff: string) =>
      master.assignSubjectTeacher(tenant, {
        academicYearId: id.year!, classId: id.A!, subjectId: id.sci!, staffId: id[staff]!,
      });
    await place('B', 4, 1, 'mat');
    await timetable.updateSchedule(tenant, id.junior!, bells('Junior', [['09:00', '09:45'], ['11:00', '11:45']]));
    await expect(assign('maths')).rejects.toMatchObject({ statusCode: 409 });
    await assign('newct');
    for (const lessons of [await live('A'), await draft('A')]) {
      const science = lessons.filter((l) => l.subjectId === id.sci);
      expect(science.length).toBeGreaterThan(0);
      expect(science.every((l) => l.staffId === id.newct)).toBe(true);
    }
  });

  it('keeps rooms and schedules that are in use', async () => {
    const { rooms } = await timetable.getSetup(tenant);
    await expect(timetable.deleteRoom(tenant, rooms[0]!.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(timetable.createRoom(tenant, 'LAB 1')).rejects.toMatchObject({ statusCode: 409 });
    await expect(timetable.deleteSchedule(tenant, id.main!)).rejects.toMatchObject({ statusCode: 409 });
    const spare = await timetable.createRoom(tenant, 'Hall');
    expect(await timetable.deleteRoom(tenant, spare.id)).toMatchObject({ deleted: true });
  });
});
