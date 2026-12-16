import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { ObjectStorageService } from '../../src/lib/storage.js';
import type {
  HomeworkActor,
  HomeworkUpload,
  PgHomeworkService,
} from '../../src/modules/homework/homework.service.js';

/**
 * Runs the homework workflow against a real PostgreSQL database.
 * Skipped unless TEST_DATABASE_URL is set. Use a local or throwaway database, never production:
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/erp_test npm test
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_hwtest_${Date.now()}`;

const tenant: TenantContext = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'hwtest',
  schemaName: SCHEMA,
  name: 'Homework Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

class MemoryStorage implements ObjectStorageService {
  readonly bucketName = 'test-bucket';
  readonly objects = new Map<string, Uint8Array>();
  failAfter = Infinity;
  isConfigured() {
    return true;
  }
  async uploadObject(input: { key: string; body: Uint8Array }) {
    if (this.objects.size >= this.failAfter) throw new Error('storage down');
    this.objects.set(input.key, input.body);
    return { bucket: this.bucketName, key: input.key, sizeBytes: input.body.byteLength };
  }
  async getPresignedUrl(input: { key: string }) {
    return `https://storage.test/${input.key}`;
  }
  async downloadObject(key: string) {
    return { bytes: this.objects.get(key)!, contentType: 'application/pdf' };
  }
  async deleteObject(key: string) {
    this.objects.delete(key);
  }
  async deleteObjects(keys: readonly string[]) {
    keys.forEach((key) => this.objects.delete(key));
  }
}

const actor = (userId: string, ...effectiveRoles: Role[]): HomeworkActor => ({
  userId,
  effectiveRoles,
});
const mathsTeacher = actor('u-maths', 'SUBJECT_TEACHER');
const scienceTeacher = actor('u-science', 'SUBJECT_TEACHER');
const admin = actor('u-admin', 'SCHOOL_ADMIN');
const coordinator = actor('u-coord', 'ACADEMIC_COORDINATOR');

const pdf = (name = 'answer.pdf'): HomeworkUpload => ({
  fileName: name,
  contentType: 'application/pdf',
  bytes: new TextEncoder().encode('%PDF-1.4 test'),
});
const text = (submissionText: string, extra: object = {}) => ({
  submissionText,
  keepFileIds: [] as string[],
  ...extra,
});
const status = (statusCode: number) => expect.objectContaining({ statusCode });
const FUTURE = '2099-01-01';

describe.skipIf(!TEST_DATABASE_URL)('Homework workflow on PostgreSQL', () => {
  const storage = new MemoryStorage();
  let sql: pg.Client;
  let service: PgHomeworkService;
  let closePools: () => Promise<void>;
  const id: Record<string, string> = {};

  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;
  const newHomework = async (maxMarks: number | null = 10, dueDate = FUTURE) =>
    insert(
      `INSERT INTO homework_assignments (class_id, subject_id, assigned_by_user_id, title, description, due_date, max_marks)
       VALUES ($1, $2, 'u-maths', 'Quadratics', 'Solve Q1 to Q10', $3, $4)`,
      [id.classA, id.maths, dueDate, maxMarks],
    );

  beforeAll(async () => {
    // Both URLs must point at the test database before any module opens a pool.
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';

    const { provisionTenantSchema } = await import('../../src/db/tenant/provisioner.js');
    const homework = await import('../../src/modules/homework/homework.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    service = new homework.PgHomeworkService(storage);

    sql = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await sql.connect();
    await sql.query(`SET search_path TO ${SCHEMA}`);
    id.year = await insert(
      `INSERT INTO academic_years (name, start_date, end_date) VALUES ('2026', '2026-06-01', '2027-05-01')`,
    );
    for (const [key, section] of [['classA', 'A'], ['classB', 'B']] as const) {
      id[key] = await insert(
        `INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', $2)`,
        [id.year, section],
      );
    }
    for (const [key, code] of [['maths', 'MAT'], ['science', 'SCI']] as const) {
      id[key] = await insert(`INSERT INTO subjects (code, name) VALUES ($1, $2)`, [code, key]);
    }
    for (const [key, subject] of [['staffMaths', 'maths'], ['staffScience', 'science']] as const) {
      id[key] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $3, $4, 'Teacher', 'SUBJECT_TEACHER')`,
        [`u-${subject}`, key, key, `${key}@school.test`],
      );
      await sql.query(
        `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
        [id.year, id.classA, id[subject], id[key]],
      );
    }
    for (const [name, cls] of [['Asha', 'classA'], ['Ravi', 'classA'], ['Bina', 'classB']] as const) {
      id[name] = await insert(
        `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, parent_name, parent_phone)
         VALUES ($1, $2, $2, $3, 'Parent', '9999999999')`,
        [`u-${name}`, name, id[cls]],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await sql?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql?.end();
    await closePools?.();
  });

  it('limits teachers to the classes and subjects they teach', async () => {
    const homeworkId = await newHomework();
    const input = { classId: id.classA!, subjectId: id.maths!, title: 'New', description: 'Do it', dueDate: FUTURE };

    expect(await service.listTargets(tenant, mathsTeacher)).toHaveLength(1);
    expect((await service.createHomework(tenant, input, mathsTeacher)).maxMarks).toBeNull();
    await expect(service.createHomework(tenant, input, scienceTeacher)).rejects.toEqual(status(403));
    await expect(
      service.createHomework(tenant, { ...input, classId: id.classB! }, mathsTeacher),
    ).rejects.toEqual(status(403));
    await expect(
      service.createHomework(tenant, { ...input, dueDate: '2020-01-01' }, mathsTeacher),
    ).rejects.toEqual(status(400));

    const query = { page: 1, pageSize: 20 };
    expect((await service.listHomework(tenant, query, mathsTeacher)).total).toBeGreaterThan(0);
    expect((await service.listHomework(tenant, query, scienceTeacher)).total).toBe(0);
    expect((await service.listHomework(tenant, query, admin)).total).toBeGreaterThan(0);
    await expect(service.getHomework(tenant, homeworkId, scienceTeacher)).rejects.toEqual(status(403));
    await expect(service.deleteHomework(tenant, homeworkId, scienceTeacher)).rejects.toEqual(status(403));
  });

  it('runs submit, return, correct and review while keeping every attempt', async () => {
    const homeworkId = await newHomework();
    const first = await service.submit(tenant, 'u-Asha', homeworkId, text('First try'), [
      pdf('C:\\photos\\page 1.pdf'),
      pdf('page 2.pdf'),
    ]);
    expect(first).toMatchObject({ attemptNumber: 1, status: 'submitted', isLate: false });
    expect(first.files.map((f) => f.fileName)).toEqual(['page 1.pdf', 'page 2.pdf']);

    const detail = await service.getHomework(tenant, homeworkId, mathsTeacher);
    expect(detail.canReview).toBe(true);
    expect(detail.students.map((s) => [s.fullName, s.status])).toEqual([
      ['Asha', 'submitted'],
      ['Ravi', 'missing'],
    ]);

    await service.reviewSubmission(
      tenant, homeworkId, first.id,
      { decision: 'returned', attemptNumber: 1, feedback: 'Show the steps' },
      mathsTeacher,
    );
    const feed = await service.getStudentFeed(tenant, 'u-Asha');
    expect(feed.items.find((i) => i.id === homeworkId)).toMatchObject({
      submissionStatus: 'returned',
      teacherFeedback: 'Show the steps',
    });

    // Keep page 1, drop page 2, add page 3.
    const second = await service.submit(
      tenant, 'u-Asha', homeworkId,
      text('Second try', { keepFileIds: [first.files[0]!.id], baseAttemptNumber: 1 }),
      [pdf('page 3.pdf')],
    );
    expect(second).toMatchObject({ attemptNumber: 2, status: 'submitted', teacherFeedback: null });
    expect(second.files.map((f) => f.fileName)).toEqual(['page 1.pdf', 'page 3.pdf']);
    expect(second.previousAttempts).toHaveLength(1);
    expect(second.previousAttempts[0]).toMatchObject({
      submissionText: 'First try',
      teacherFeedback: 'Show the steps',
      status: 'returned',
    });
    expect(second.previousAttempts[0]!.files).toHaveLength(2);

    // The teacher still had attempt 1 open.
    const review = { decision: 'reviewed' as const, marksObtained: 8.5, feedback: 'Better' };
    await expect(
      service.reviewSubmission(tenant, homeworkId, first.id, { ...review, attemptNumber: 1 }, mathsTeacher),
    ).rejects.toEqual(status(409));
    expect(
      await service.reviewSubmission(tenant, homeworkId, first.id, { ...review, attemptNumber: 2 }, mathsTeacher),
    ).toMatchObject({ status: 'reviewed', marksObtained: 8.5 });
    await expect(service.submit(tenant, 'u-Asha', homeworkId, text('Again'), [])).rejects.toEqual(status(409));

    const listed = await service.listHomework(tenant, { page: 1, pageSize: 50 }, mathsTeacher);
    expect(listed.items.find((i) => i.id === homeworkId)).toMatchObject({
      classSize: 2,
      submittedCount: 1,
      toReviewCount: 0,
      reviewedCount: 1,
    });
  });

  it('marks late work, but not a correction the teacher asked for', async () => {
    const lateId = await newHomework(null, '2020-01-01');
    expect(await service.submit(tenant, 'u-Asha', lateId, text('Sorry'), [])).toMatchObject({
      status: 'late',
      isLate: true,
    });

    const homeworkId = await newHomework(null);
    const onTime = await service.submit(tenant, 'u-Asha', homeworkId, text('On time'), []);
    await service.reviewSubmission(
      tenant, homeworkId, onTime.id,
      { decision: 'returned', attemptNumber: 1, feedback: 'Fix Q2' },
      admin,
    );
    await sql.query(`UPDATE homework_assignments SET due_date = '2020-01-01' WHERE id = $1`, [homeworkId]);
    expect(await service.submit(tenant, 'u-Asha', homeworkId, text('Fixed'), [])).toMatchObject({
      status: 'submitted',
      isLate: false,
    });
  });

  it('enforces marks rules and who may review', async () => {
    const homeworkId = await newHomework(10);
    const { id: submissionId } = await service.submit(tenant, 'u-Ravi', homeworkId, text('Done'), []);
    const review = (who: HomeworkActor, marksObtained: number | null) =>
      service.reviewSubmission(
        tenant, homeworkId, submissionId,
        { decision: 'reviewed', attemptNumber: 1, marksObtained },
        who,
      );
    await expect(review(mathsTeacher, 11)).rejects.toEqual(status(400));
    await expect(review(mathsTeacher, null)).rejects.toEqual(status(400));
    await expect(review(scienceTeacher, 5)).rejects.toEqual(status(403));
    await expect(review(coordinator, 5)).rejects.toEqual(status(403));
    expect((await service.getHomework(tenant, homeworkId, coordinator)).canReview).toBe(false);
    expect((await review(admin, 0)).marksObtained).toBe(0);
  });

  it('keeps files private and cleans them up', async () => {
    const homeworkId = await newHomework();
    const before = storage.objects.size;
    const submission = await service.submit(tenant, 'u-Asha', homeworkId, text(''), [pdf()]);
    const fileId = submission.files[0]!.id;

    expect((await service.getStudentFileUrl(tenant, 'u-Asha', fileId)).url).toContain('https://');
    await expect(service.getStudentFileUrl(tenant, 'u-Ravi', fileId)).rejects.toEqual(status(404));
    await service.getTeacherFileUrl(tenant, fileId, mathsTeacher);
    await expect(service.getTeacherFileUrl(tenant, fileId, scienceTeacher)).rejects.toEqual(status(403));

    // Another student's file id cannot be pulled into your own work.
    await expect(
      service.submit(tenant, 'u-Ravi', homeworkId, text('x', { keepFileIds: [fileId] }), []),
    ).rejects.toEqual(status(400));
    await expect(service.submit(tenant, 'u-Bina', homeworkId, text('x'), [])).rejects.toEqual(status(403));
    await expect(service.submit(tenant, 'u-Ravi', homeworkId, text(''), [])).rejects.toEqual(status(400));
    await expect(
      service.submit(tenant, 'u-Ravi', homeworkId, text(''), Array.from({ length: 6 }, () => pdf())),
    ).rejects.toEqual(status(400));
    await expect(
      service.submit(tenant, 'u-Ravi', homeworkId, text(''), [
        { ...pdf('virus.pdf'), bytes: new TextEncoder().encode('MZ not a pdf') },
      ]),
    ).rejects.toEqual(status(400));

    // A failed second upload leaves nothing behind.
    storage.failAfter = storage.objects.size + 1;
    await expect(
      service.submit(tenant, 'u-Ravi', homeworkId, text(''), [pdf(), pdf()]),
    ).rejects.toThrow('storage down');
    storage.failAfter = Infinity;
    expect(storage.objects.size).toBe(before + 1);

    await service.deleteHomework(tenant, homeworkId, mathsTeacher);
    expect(storage.objects.size).toBe(before);
  });

  it('accepts only one of two simultaneous first submissions', async () => {
    const homeworkId = await newHomework();
    const before = storage.objects.size;
    const results = await Promise.allSettled(
      ['Phone', 'Laptop'].map((device) =>
        service.submit(tenant, 'u-Ravi', homeworkId, text(device, { baseAttemptNumber: 0 }), [pdf()]),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: status(409) });
    expect(storage.objects.size).toBe(before + 1);
  });

  it('removes stored files when a student is deleted', async () => {
    const { PgSchoolMasterService } = await import(
      '../../src/modules/school-master/school-master.service.js'
    );
    await sql.query(`UPDATE students SET auth_user_id = NULL WHERE full_name = 'Ravi'`);
    const { rows } = await sql.query<{ object_key: string }>(
      `SELECT f.object_key FROM homework_submission_files f
       JOIN homework_submissions s ON s.id = f.submission_id WHERE s.student_id = $1`,
      [id.Ravi],
    );
    expect(rows.length).toBeGreaterThan(0);
    await new PgSchoolMasterService(undefined, storage).deleteStudent(tenant, id.Ravi!);
    rows.forEach((row) => expect(storage.objects.has(row.object_key)).toBe(false));
  });
});
