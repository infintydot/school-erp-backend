import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgPortalsService } from '../../src/modules/portals/portals.service.js';
import type { PgTeachersService } from '../../src/modules/teachers/teachers.service.js';
import type { TeachersActor } from '../../src/modules/teachers/teaching-access.js';

/**
 * Student goals against a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set.
 * Use a local or throwaway database, never production:
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/erp_test npm test
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_goalstest_${Date.now()}`;

const tenant: TenantContext = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'goalstest',
  schemaName: SCHEMA,
  name: 'Goals Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

const actor = (userId: string, ...effectiveRoles: Role[]): TeachersActor => ({
  userId,
  effectiveRoles,
});
const mathsTeacher = actor('u-maths', 'SUBJECT_TEACHER');
const status = (statusCode: number) => expect.objectContaining({ statusCode });

const THREE_SECTIONS = [
  { label: '1-Mark', marksPerQuestion: 1, questionCount: 10 },
  { label: '2-Mark', marksPerQuestion: 2, questionCount: 10 },
  { label: '5-Mark', marksPerQuestion: 5, questionCount: 4 },
];

describe.skipIf(!TEST_DATABASE_URL)('Student goals on PostgreSQL', () => {
  let sql: pg.Client;
  let teachers: PgTeachersService;
  let portals: PgPortalsService;
  let closePools: () => Promise<void>;
  const id: Record<string, string> = {};

  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;

  /** Creates a 50-mark maths test for Asha and enters her section marks. */
  const scoredExam = async (examDate: string, marks: number[], published = true) => {
    const exam = await teachers.createExam(
      tenant,
      {
        academicYearId: id.year!,
        classId: id.classA!,
        subjectId: id.maths!,
        title: `Test ${examDate}`,
        examType: 'monthly',
        examDate,
        maxMarks: 50,
        sections: THREE_SECTIONS,
      },
      mathsTeacher,
    );
    const sheet = await teachers.getExamMarksSheet(tenant, exam.id, mathsTeacher);
    await teachers.enterBulkMarks(
      tenant,
      exam.id,
      {
        entries: [
          {
            studentId: id.Asha!,
            isAbsent: false,
            sectionMarks: sheet.sections.map((section, i) => ({
              sectionId: section.id,
              marksObtained: marks[i]!,
            })),
          },
        ],
        clearStudentIds: [],
      },
      mathsTeacher,
    );
    if (published) await teachers.publishExamMarks(tenant, exam.id, { allowMissing: true }, mathsTeacher);
    return exam;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';

    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const teachersModule = await import('../../src/modules/teachers/teachers.service.js');
    const portalsModule = await import('../../src/modules/portals/portals.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    teachers = new teachersModule.PgTeachersService();
    portals = new portalsModule.PgPortalsService();

    sql = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await sql.connect();
    await sql.query(`SET search_path TO ${SCHEMA}`);
    id.year = await insert(
      `INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026', '2026-06-01', '2027-05-01', true)`,
    );
    id['staff-maths'] = await insert(
      `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
       VALUES ('u-maths', 'maths', 'maths', 'maths@school.test', 'Teacher', 'SUBJECT_TEACHER')`,
    );
    id.classA = await insert(
      `INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', 'A')`,
      [id.year],
    );
    id.maths = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'maths')`);
    id.science = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'science')`);
    await sql.query(
      `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
      [id.year, id.classA, id.maths, id['staff-maths']],
    );
    id.Asha = await insert(
      `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, roll_number, parent_name, parent_phone)
       VALUES ('u-Asha', 'Asha', 'Asha', $1, '10', 'Parent', '9999999999')`,
      [id.classA],
    );
  }, 60_000);

  afterAll(async () => {
    await sql?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql?.end();
    await closePools?.();
  });

  it('builds goals from published marks only', async () => {
    // Three published tests at 42% (8 + 7 + 6 out of 50), then a newer draft that must be ignored.
    await scoredExam('2026-07-01', [8, 7, 6]);
    await scoredExam('2026-08-01', [8, 7, 6]);
    await scoredExam('2026-09-01', [8, 7, 6]);
    await scoredExam('2026-10-01', [0, 0, 0], false);

    const view = await portals.getStudentGoals(tenant, 'u-Asha');
    expect(view.academicYear?.id).toBe(id.year);
    expect(view.subjects.map((s) => s.subjectName)).toEqual(['maths']);
    expect(view.subjects[0]!.analysis).toMatchObject({
      status: 'no_target',
      recentAveragePercentage: 42,
      recentExamCount: 3,
    });
  });

  it('saves a target and returns the gap, with a non-blocking hint', async () => {
    const saved = await portals.setStudentGoal(tenant, 'u-Asha', id.maths!, 60);
    expect(saved.subject).toMatchObject({ targetPercentage: 60, setAt: expect.any(String) });
    expect(saved.subject.analysis).toMatchObject({ status: 'in_progress', gapPoints: 18 });
    expect(saved.hint).toBeNull();

    expect((await portals.setStudentGoal(tenant, 'u-Asha', id.maths!, 100)).hint).toMatch(/big jump/);
    expect((await portals.setStudentGoal(tenant, 'u-Asha', id.maths!, 40)).hint).toMatch(/already reached/);

    const again = await portals.setStudentGoal(tenant, 'u-Asha', id.maths!, 60);
    expect(again.subject.targetPercentage).toBe(60);
    const view = await portals.getStudentGoals(tenant, 'u-Asha');
    expect(view.subjects[0]!.targetPercentage).toBe(60);
  });

  it('refuses a subject the class does not take this year', async () => {
    await expect(portals.setStudentGoal(tenant, 'u-Asha', id.science!, 70)).rejects.toMatchObject(
      status(403),
    );
  });

  it('lets a student remove a target, which keeps the subject and its guidance', async () => {
    const view = await portals.deleteStudentGoal(tenant, 'u-Asha', id.maths!);
    expect(view.subjects[0]).toMatchObject({
      targetPercentage: null,
      analysis: { status: 'no_target', recentAveragePercentage: 42 },
    });
  });

  it('shows goals to a parent only for a linked child', async () => {
    await expect(portals.getChildGoals(tenant, 'u-unlinked-parent', id.Asha!)).rejects.toThrow();
  });
});
