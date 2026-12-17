import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgPortalsService } from '../../src/modules/portals/portals.service.js';
import type { PgTeachersService } from '../../src/modules/teachers/teachers.service.js';
import type { TeachersActor } from '../../src/modules/teachers/teaching-access.js';

/**
 * Runs marks entry, publishing and doubts against a real PostgreSQL database.
 * Skipped unless TEST_DATABASE_URL is set. Use a local or throwaway database, never production:
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/erp_test npm test
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_markstest_${Date.now()}`;

const tenant: TenantContext = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'markstest',
  schemaName: SCHEMA,
  name: 'Marks Test School',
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
const scienceTeacher = actor('u-science', 'SUBJECT_TEACHER');
const classTeacher = actor('u-ct', 'CLASS_TEACHER');
const coordinator = actor('u-coord', 'EXAM_COORDINATOR');
const admin = actor('u-admin', 'SCHOOL_ADMIN');

const status = (statusCode: number) => expect.objectContaining({ statusCode });
const THREE_SECTIONS = [
  { label: '1-Mark', marksPerQuestion: 1, questionCount: 10 },
  { label: '2-Mark', marksPerQuestion: 2, questionCount: 10 },
  { label: '5-Mark', marksPerQuestion: 5, questionCount: 4 },
];

describe.skipIf(!TEST_DATABASE_URL)('Marks workflow on PostgreSQL', () => {
  let sql: pg.Client;
  let service: PgTeachersService;
  let portals: PgPortalsService;
  let closePools: () => Promise<void>;
  let migrationV10: string;
  const id: Record<string, string> = {};

  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;

  const newExam = (sections = THREE_SECTIONS, maxMarks = 50) =>
    service.createExam(
      tenant,
      {
        academicYearId: id.year!,
        classId: id.classA!,
        subjectId: id.maths!,
        title: 'Monthly Test',
        examType: 'monthly',
        examDate: '2026-07-15',
        maxMarks,
        sections,
      },
      mathsTeacher,
    );
  const save = (
    examId: string,
    entries: Array<{
      studentId: string;
      marksObtained?: number;
      sectionMarks?: Array<{ sectionId: string; marksObtained: number }>;
      isAbsent?: boolean;
    }>,
    by = mathsTeacher,
    clearStudentIds: string[] = [],
  ) =>
    service.enterBulkMarks(
      tenant,
      examId,
      { entries: entries.map((e) => ({ isAbsent: false, ...e })), clearStudentIds },
      by,
    );
  const sheetOf = (examId: string, by = mathsTeacher) =>
    service.getExamMarksSheet(tenant, examId, by);
  /** Section marks in section order, e.g. [8, 12, 15]. */
  const sectioned = async (examId: string, studentId: string, marks: number[]) => ({
    studentId,
    sectionMarks: (await sheetOf(examId)).sections.map((s, i) => ({
      sectionId: s.id,
      marksObtained: marks[i]!,
    })),
  });
  const publish = (examId: string, allowMissing = false, by = mathsTeacher) =>
    service.publishExamMarks(tenant, examId, { allowMissing }, by);

  beforeAll(async () => {
    // Both URLs must point at the test database before any module opens a pool.
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';

    const provisioner = await import('../../src/db/tenant/provisioner.js');
    migrationV10 = provisioner.TENANT_MIGRATIONS.find((m) => m.version === 10)!.sql;
    const teachers = await import('../../src/modules/teachers/teachers.service.js');
    const portalsModule = await import('../../src/modules/portals/portals.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    service = new teachers.PgTeachersService();
    portals = new portalsModule.PgPortalsService();

    sql = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await sql.connect();
    await sql.query(`SET search_path TO ${SCHEMA}`);
    id.year = await insert(
      `INSERT INTO academic_years (name, start_date, end_date) VALUES ('2026', '2026-06-01', '2027-05-01')`,
    );
    for (const [key, role] of [
      ['maths', 'SUBJECT_TEACHER'],
      ['science', 'SUBJECT_TEACHER'],
      ['ct', 'CLASS_TEACHER'],
    ] as const) {
      id[`staff-${key}`] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $2, $3, 'Teacher', $4)`,
        [`u-${key}`, key, `${key}@school.test`, role],
      );
    }
    for (const [key, section, teacher] of [
      ['classA', 'A', id['staff-ct']],
      ['classB', 'B', null],
    ] as const) {
      id[key] = await insert(
        `INSERT INTO classes (academic_year_id, grade_name, section, class_teacher_staff_id) VALUES ($1, '10', $2, $3)`,
        [id.year, section, teacher],
      );
    }
    for (const [key, code] of [['maths', 'MAT'], ['science', 'SCI']] as const) {
      id[key] = await insert(`INSERT INTO subjects (code, name) VALUES ($1, $2)`, [code, key]);
      await sql.query(
        `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
        [id.year, id.classA, id[key], id[`staff-${key}`]],
      );
    }
    for (const [name, cls, roll] of [
      ['Asha', 'classA', '10'],
      ['Ravi', 'classA', '2'],
      ['Mani', 'classA', null],
      ['Bina', 'classB', '1'],
    ] as const) {
      id[name] = await insert(
        `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, roll_number, parent_name, parent_phone)
         VALUES ($1, $2, $2, $3, $4, 'Parent', '9999999999')`,
        [`u-${name}`, name, id[cls], roll],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await sql?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql?.end();
    await closePools?.();
  });

  it('adds up sections, keeps drafts private and shows marks once published', async () => {
    const exam = await newExam();
    const empty = await sheetOf(exam.id);
    expect(empty.exam).toMatchObject({ className: '10-A', subjectName: 'maths', marksPublishedAt: null });
    expect(empty.sections.map((s) => [s.label, s.maxMarks])).toEqual([
      ['1-Mark', 10],
      ['2-Mark', 20],
      ['5-Mark', 20],
    ]);
    // Roll 2 before roll 10, no roll number last, and nobody from class B.
    expect(empty.students.map((s) => [s.fullName, s.mark])).toEqual([
      ['Ravi', null],
      ['Asha', null],
      ['Mani', null],
    ]);

    await expect(publish(exam.id)).rejects.toEqual(status(400));
    const result = await save(exam.id, [
      await sectioned(exam.id, id.Asha!, [8, 12, 15]),
      await sectioned(exam.id, id.Ravi!, [4, 6, 5.5]),
    ]);
    expect(result).toMatchObject({ totalEntered: 2, bucketCounts: { weak: 1, good: 1 } });
    const saved = (await sheetOf(exam.id)).students.find((s) => s.fullName === 'Asha')!.mark!;
    expect(saved).toMatchObject({ marksObtained: 35, percentage: 70, bucket: 'good' });
    expect(saved.sectionMarks.map((m) => m.marksObtained)).toEqual([8, 12, 15]);

    const seenByAsha = async () =>
      (await portals.getStudentProgress(tenant, 'u-Asha')).recentExams.filter((e) => e.examId === exam.id);
    expect(await seenByAsha()).toEqual([]);
    await expect(publish(exam.id)).rejects.toEqual(status(409)); // Mani has no marks yet.
    expect((await publish(exam.id, true)).marksPublishedAt).not.toBeNull();
    expect(await seenByAsha()).toMatchObject([{ marksObtained: 35, isAbsent: false }]);

    // Corrections after publishing are allowed; removing a student or the sections is not.
    await save(exam.id, [await sectioned(exam.id, id.Asha!, [10, 12, 15])]);
    expect(await seenByAsha()).toMatchObject([{ marksObtained: 37 }]);
    await expect(save(exam.id, [], mathsTeacher, [id.Asha!])).rejects.toEqual(status(409));
    await expect(
      service.setExamSections(tenant, exam.id, { sections: [], clearMarks: true }, mathsTeacher),
    ).rejects.toEqual(status(409));

    await service.unpublishExamMarks(tenant, exam.id, mathsTeacher);
    expect(await seenByAsha()).toEqual([]);
    expect(await save(exam.id, [], mathsTeacher, [id.Asha!])).toMatchObject({ clearedCount: 1 });
    const { rows } = await sql.query(
      `SELECT action FROM tenant_audit_logs WHERE entity_id = $1 ORDER BY created_at`,
      [exam.id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'exam_marks.saved',
      'exam_marks.published',
      'exam_marks.saved',
      'exam_marks.unpublished',
      'exam_marks.saved',
    ]);
  });

  it('rejects marks that do not fit the exam', async () => {
    const exam = await newExam();
    const good = await sectioned(exam.id, id.Asha!, [1, 2, 3]);
    await expect(save(exam.id, [await sectioned(exam.id, id.Asha!, [11, 2, 3])])).rejects.toEqual(status(400));
    await expect(save(exam.id, [{ studentId: id.Asha!, marksObtained: 40 }])).rejects.toEqual(status(400));
    await expect(
      save(exam.id, [{ ...good, sectionMarks: good.sectionMarks.slice(1) }]),
    ).rejects.toEqual(status(400));
    // One bad student stops the whole save, so nothing is half written.
    await expect(
      save(exam.id, [good, { ...good, studentId: id.Bina! }]),
    ).rejects.toEqual(status(400));
    expect((await sheetOf(exam.id)).students.every((s) => s.mark === null)).toBe(true);

    const plain = await newExam([], 100);
    await expect(save(plain.id, [good])).rejects.toEqual(status(400));
    await expect(save(plain.id, [{ studentId: id.Asha! }])).rejects.toEqual(status(400));
    await expect(save(plain.id, [{ studentId: id.Asha!, marksObtained: 101 }])).rejects.toEqual(status(400));
  });

  it('limits marks to the teachers of that class and subject', async () => {
    const exam = await newExam();
    const entry = await sectioned(exam.id, id.Asha!, [1, 2, 3]);

    await expect(sheetOf(exam.id, scienceTeacher)).rejects.toEqual(status(403));
    await expect(save(exam.id, [entry], scienceTeacher)).rejects.toEqual(status(403));
    await expect(publish(exam.id, true, scienceTeacher)).rejects.toEqual(status(403));
    await expect(service.getExamBucketing(tenant, exam.id, scienceTeacher)).rejects.toEqual(status(403));
    await expect(
      service.updateExam(tenant, exam.id, { title: 'Mine now' }, scienceTeacher),
    ).rejects.toEqual(status(403));
    // Students and parents hold marks:read for their own portal, not for class lists.
    await expect(sheetOf(exam.id, actor('u-Asha', 'STUDENT'))).rejects.toEqual(status(403));

    await save(exam.id, [entry], classTeacher);
    await save(exam.id, [entry], coordinator);
    expect((await sheetOf(exam.id, actor('u-ac', 'ACADEMIC_COORDINATOR'))).canEdit).toBe(false);

    const listed = async (by: TeachersActor) =>
      (await service.listExams(tenant, {}, by)).some((e) => e.id === exam.id);
    expect(await listed(mathsTeacher)).toBe(true);
    expect(await listed(classTeacher)).toBe(true);
    expect(await listed(admin)).toBe(true);
    expect(await listed(scienceTeacher)).toBe(false);
    expect(await listed(actor('u-Asha', 'STUDENT'))).toBe(false);

    await sql.query(`UPDATE staff_profiles SET is_active = FALSE WHERE auth_user_id = 'u-ct'`);
    await expect(save(exam.id, [entry], classTeacher)).rejects.toEqual(status(403));
    await sql.query(`UPDATE staff_profiles SET is_active = TRUE WHERE auth_user_id = 'u-ct'`);
  });

  it('keeps absent students out of averages and groups', async () => {
    const exam = await newExam([], 100);
    const result = await save(exam.id, [
      { studentId: id.Asha!, marksObtained: 90 },
      { studentId: id.Ravi!, marksObtained: 70 },
      { studentId: id.Mani!, isAbsent: true },
    ]);
    expect(result).toMatchObject({ absentCount: 1, weakStudentIds: [] });
    const report = await service.getExamBucketing(tenant, exam.id, mathsTeacher);
    expect(report.stats).toEqual({
      totalStudents: 3,
      absentCount: 1,
      averagePercentage: 80,
      highestMarks: 90,
      lowestMarks: 70,
    });
    expect(report.buckets.weak).toEqual([]);

    await publish(exam.id);
    const progress = await portals.getStudentProgress(tenant, 'u-Mani');
    expect(progress.recentExams).toMatchObject([{ isAbsent: true, bucket: 'absent' }]);
    expect(progress.subjectTrends).toEqual([]);
  });

  it('keeps percentages right when the total or the sections change', async () => {
    const plain = await newExam([], 100);
    await save(plain.id, [{ studentId: id.Asha!, marksObtained: 45 }]);
    await service.updateExam(tenant, plain.id, { maxMarks: 50 }, mathsTeacher);
    const mark = async () => (await sheetOf(plain.id)).students.find((s) => s.fullName === 'Asha')!.mark;
    expect(await mark()).toMatchObject({ percentage: 90, bucket: 'high' });
    await expect(
      service.updateExam(tenant, plain.id, { maxMarks: 40 }, mathsTeacher),
    ).rejects.toEqual(status(400));

    // Splitting into sections would lose the saved total, so it has to be confirmed.
    const change = { sections: THREE_SECTIONS, clearMarks: false };
    await expect(service.setExamSections(tenant, plain.id, change, mathsTeacher)).rejects.toEqual(status(409));
    expect(
      await service.setExamSections(tenant, plain.id, { ...change, clearMarks: true }, mathsTeacher),
    ).toHaveLength(3);
    expect(await mark()).toBeNull();
    await expect(
      service.updateExam(tenant, plain.id, { maxMarks: 60 }, mathsTeacher),
    ).rejects.toEqual(status(400));
  });

  it('shows doubts only to the teachers who handle them', async () => {
    const ask = (subject: string, staff: string | null = null) =>
      insert(
        `INSERT INTO doubt_tickets (student_id, class_id, subject_id, assigned_staff_id, question)
         VALUES ($1, $2, $3, $4, 'Why?')`,
        [id.Asha, id.classA, id[subject], staff],
      );
    const mathsDoubt = await ask('maths');
    const routed = await ask('science', id['staff-maths']);
    const scienceDoubt = await ask('science');
    const queue = async (by: TeachersActor) =>
      new Set((await service.listDoubtQueue(tenant, {}, by)).map((t) => t.id));

    expect(await queue(mathsTeacher)).toEqual(new Set([mathsDoubt, routed]));
    expect(await queue(scienceTeacher)).toEqual(new Set([routed, scienceDoubt]));
    expect((await queue(admin)).size).toBe(3);

    const answer = { answer: 'Because of the discriminant.' };
    await expect(
      service.resolveDoubtTicket(tenant, scienceDoubt, answer, mathsTeacher),
    ).rejects.toEqual(status(404));
    expect(await service.resolveDoubtTicket(tenant, mathsDoubt, answer, mathsTeacher)).toMatchObject({
      status: 'resolved',
      resolvedByUserId: 'u-maths',
    });
  });

  it('keeps marks saved before this version visible after migrating', async () => {
    const old = await newExam([], 100);
    const untouched = await newExam([], 100);
    await save(old.id, [
      { studentId: id.Asha!, marksObtained: 88 },
      { studentId: id.Mani!, isAbsent: true },
    ]);
    await sql.query(`UPDATE exam_marks SET bucket = 'average' WHERE exam_id = $1`, [old.id]);
    await sql.query(migrationV10);

    expect((await sheetOf(old.id)).exam.marksPublishedAt).not.toBeNull();
    expect((await sheetOf(untouched.id)).exam.marksPublishedAt).toBeNull();
    const buckets = (await sheetOf(old.id)).students.map((s) => [s.fullName, s.mark?.bucket]);
    expect(buckets).toEqual([['Ravi', undefined], ['Asha', 'high'], ['Mani', 'absent']]);
  });
  it('shows class analytics and student progress, with drafts only to staff', async () => {
    const exam = await newExam(THREE_SECTIONS, 50);
    const sections = (await sheetOf(exam.id)).sections;
    await save(exam.id, [
      await sectioned(exam.id, id.Asha!, [8, 12, 15]),
      await sectioned(exam.id, id.Ravi!, [4, 6, 5]),
      { studentId: id.Mani!, isAbsent: true },
    ]);

    const target = { classId: id.classA!, subjectId: id.maths! };
    const analytics = await service.getClassAnalytics(tenant, target, mathsTeacher);
    const row = analytics.exams.find((e) => e.examId === exam.id)!;
    expect(row).toMatchObject({
      isDraft: true,
      enteredCount: 3,
      absentCount: 1,
      averagePercentage: 50,
      buckets: { weak: 1, average: 0, good: 1, high: 0 },
    });
    // Asha 80%, Ravi 40% on 1-Mark; 60% and 30% on 2-Mark; 75% and 25% on 5-Mark.
    expect(row.sections.map((s) => [s.label, s.averagePercentage, s.studentCount])).toEqual([
      ['1-Mark', 60, 2],
      ['2-Mark', 45, 2],
      ['5-Mark', 50, 2],
    ]);
    expect(sections).toHaveLength(3);

    await expect(service.getClassAnalytics(tenant, target, actor('u-other', 'SUBJECT_TEACHER')))
      .rejects.toMatchObject(status(403));

    // Drafts: staff see them, families do not.
    const staffView = await service.getStudentProgressForStaff(tenant, id.Asha!, mathsTeacher);
    expect(staffView.recentExams.find((e) => e.examId === exam.id)).toMatchObject({
      isDraft: true,
      percentage: 70,
      sections: expect.arrayContaining([expect.objectContaining({ label: '1-Mark', percentage: 80 })]),
    });
    expect(
      (await portals.getStudentProgress(tenant, 'u-Asha')).recentExams.map((e) => e.examId),
    ).not.toContain(exam.id);
    await expect(
      service.getStudentProgressForStaff(tenant, id.Asha!, actor('u-other', 'SUBJECT_TEACHER')),
    ).rejects.toMatchObject(status(403));

    await publish(exam.id);
    const published = await portals.getStudentProgress(tenant, 'u-Asha');
    expect(published.recentExams.find((e) => e.examId === exam.id)).toMatchObject({
      isDraft: false,
      sections: expect.arrayContaining([expect.objectContaining({ label: '5-Mark', maxMarks: 20 })]),
    });
    // A parent who is not linked to this child is refused.
    await expect(portals.getChildProgress(tenant, 'u-parent', id.Asha!)).rejects.toThrow();
  });
});
