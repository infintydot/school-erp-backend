import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgTimetableService } from '../../src/modules/timetable/timetable.service.js';
import { dropTestSchema, openTestDatabase } from '../helpers/test-database.js';

/** Auto-fill on a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_autofilltest_${Date.now()}`;
const tenant: TenantContext = {
  id: '66666666-6666-4666-8666-666666666666',
  slug: 'autofilltest',
  schemaName: SCHEMA,
  name: 'Autofill Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};
const admin = { userId: 'u-admin', effectiveRoles: ['SCHOOL_ADMIN' as const] };

describe.skipIf(!TEST_DATABASE_URL)('Timetable auto-fill on PostgreSQL', () => {
  let sql: pg.Pool;
  let timetable: PgTimetableService;
  let closePools: () => Promise<void>;
  const id: Record<string, string> = {};
  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;
  const lessons = async (cls: string) => (await timetable.getBoard(tenant, id[cls]!)).lessons;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';
    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const service = await import('../../src/modules/timetable/timetable.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    timetable = new service.PgTimetableService();
    sql = openTestDatabase(TEST_DATABASE_URL!, SCHEMA);

    id.year = await insert(`INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026', '2026-06-01', '2027-05-01', true)`);
    id.oldYear = await insert(`INSERT INTO academic_years (name, start_date, end_date) VALUES ('2025', '2025-06-01', '2026-05-01')`);
    for (const key of ['science', 'maths']) {
      id[key] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $2, $3, 'Teacher', 'SUBJECT_TEACHER')`,
        [`u-${key}`, key, `${key}@school.test`],
      );
    }
    for (const [key, year] of [['A', id.year], ['B', id.year], ['C', id.year], ['Old', id.oldYear]]) {
      id[key!] = await insert(`INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', $2)`, [year, key]);
    }
    id.sci = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'Science')`);
    id.mat = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'Maths')`);
    for (const [cls, subject, staff, weekly] of [
      ['A', 'sci', 'science', 2], ['A', 'mat', 'maths', 2],
      ['B', 'sci', 'science', 3], ['B', 'mat', 'maths', null],
    ] as const) {
      id[`${cls}-${subject}`] = await insert(
        `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id, weekly_periods) VALUES ($1, $2, $3, $4, $5)`,
        [id.year, id[cls], id[subject], id[staff], weekly],
      );
    }
    // Two days of two periods: four places a week.
    const { id: bells } = await timetable.createSchedule(tenant, {
      name: 'Main',
      workingDays: [1, 2],
      periods: [
        { label: '', startTime: '09:00', endTime: '09:45', isBreak: false },
        { label: '', startTime: '09:45', endTime: '10:00', isBreak: true },
        { label: '', startTime: '10:00', endTime: '10:45', isBreak: false },
      ],
    });
    for (const cls of ['A', 'B']) await timetable.setClassSchedule(tenant, id[cls]!, bells);
    await timetable.placeLesson(tenant, id.A!, { day: 1, period: 1 }, { subjectId: id.sci! }, admin);
    await timetable.publishDraft(tenant);
  });

  afterAll(async () => {
    await sql?.end();
    await closePools?.();
    await dropTestSchema(TEST_DATABASE_URL!, SCHEMA);
  });

  it('previews the whole current year without changing anything, and explains what is left out', async () => {
    const preview = await timetable.previewAutofill(tenant);
    // Science has 4 places; 1 is taken and 10-A still needs 1, so one of the 3 lessons of 10-B cannot fit.
    expect(preview.lessons).toHaveLength(5);
    expect(preview.missing).toEqual([expect.objectContaining({ subjectName: 'Science', count: 1, reason: 'teacher_busy' })]);
    expect(preview.classes.map((c) => c.className)).toEqual(['10-A', '10-B']);
    expect(preview.noWeeklyNumber).toEqual([{ className: '10-B', subjects: ['Maths'] }]);
    expect(preview.notReady).toEqual([{ className: '10-C', reason: 'no_bell_schedule' }]);
    expect((await timetable.getDraftStatus(tenant)).startedAt).toBeNull();
  });

  it('adds one class to the draft with the right teacher and times, and keeps the lesson that was there', async () => {
    const { lessons: found, missing } = await timetable.previewAutofill(tenant, id.A!);
    expect(found).toHaveLength(3);
    expect(missing).toEqual([]);
    await timetable.applyAutofill(tenant, found, admin);
    const week = await lessons('A');
    expect(week).toHaveLength(4);
    expect(week[0]).toMatchObject({ dayOfWeek: 1, periodNumber: 1, subjectId: id.sci, staffId: id.science });
    expect(week.filter((l) => l.subjectId === id.sci).map((l) => l.dayOfWeek)).toEqual([1, 2]);
    expect(week.filter((l) => l.periodNumber === 2).every((l) => l.startTime === '10:00' && l.endTime === '10:45')).toBe(true);
    const { rows } = await sql.query('SELECT 1 FROM timetable_slots');
    expect(rows).toHaveLength(1); // the live timetable waits for Publish
  });

  it('adds nothing when the timetable changed after the preview', async () => {
    const { lessons: found } = await timetable.previewAutofill(tenant, id.B!);
    expect(found).toHaveLength(2);
    const { day, period } = found[0]!;
    await timetable.placeLesson(tenant, id.B!, { day, period }, { subjectId: id.sci! }, admin);
    await expect(timetable.applyAutofill(tenant, found, admin)).rejects.toMatchObject({ statusCode: 409 });
    expect(await lessons('B')).toHaveLength(1);
    await timetable.removeLesson(tenant, id.B!, { day, period }, admin);

    await timetable.setWeeklyPeriods(tenant, id['B-sci']!, 1);
    await expect(timetable.applyAutofill(tenant, found, admin)).rejects.toMatchObject({ statusCode: 409 });
    await timetable.setWeeklyPeriods(tenant, id['B-sci']!, 3);
    expect(await lessons('B')).toEqual([]);
  });

  it('refuses lessons that double-book a teacher', async () => {
    await expect(
      timetable.applyAutofill(tenant, [{ classId: id.B!, subjectId: id.sci!, day: 1, period: 1 }], admin),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('science is already teaching 10-A') });
  });
});
