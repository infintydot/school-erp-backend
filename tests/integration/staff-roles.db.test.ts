import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type { PgSchoolMasterService } from '../../src/modules/school-master/school-master.service.js';
import { dropTestSchema, ensureAuthUsers, openTestDatabase } from '../helpers/test-database.js';

/** Staff roles on a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_rolestest_${Date.now()}`;
const tenant: TenantContext = {
  id: randomUUID(),
  slug: 'rolestest',
  schemaName: SCHEMA,
  name: 'Roles Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

describe.skipIf(!TEST_DATABASE_URL)('Staff roles on PostgreSQL', () => {
  let sql: pg.Pool;
  let master: PgSchoolMasterService;
  let closePools: () => Promise<void>;
  let sync: () => Promise<unknown>;
  const id: Record<string, string> = {};
  const login = (key: string) => `${tenant.id}-${key}`;
  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;
  const rolesOf = async (key: string) => {
    const { rows } = await sql.query<{ role: string; secondary_roles: string[]; primary_role: string }>(
      `SELECT u.role::text, u.secondary_roles, s.primary_role
       FROM saas_core.auth_users u JOIN staff_profiles s ON s.auth_user_id = u.id WHERE u.id = $1`,
      [login(key)],
    );
    expect(rows[0]!.primary_role).toBe(rows[0]!.role); // the two copies of the main role stay the same
    return [rows[0]!.role, ...rows[0]!.secondary_roles];
  };
  const actor = (key: string, role: Role = 'SCHOOL_ADMIN') => ({ userId: login(key), role, effectiveRoles: [role] });
  const teach = (key: string, subject = 'mat') =>
    master.assignSubjectTeacher(tenant, {
      academicYearId: id.year!, classId: id.A!, subjectId: id[subject]!, staffId: id[key]!,
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';
    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const masterModule = await import('../../src/modules/school-master/school-master.service.js');
    const { withTenantDb } = await import('../../src/db/tenant/tenant-db.js');
    const { syncTeacherRoles } = await import('../../src/modules/school-master/staff-roles.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });
    master = new masterModule.PgSchoolMasterService();
    sql = openTestDatabase(TEST_DATABASE_URL!, SCHEMA);
    await ensureAuthUsers(sql);
    sync = () => withTenantDb(SCHEMA, (db) => syncTeacherRoles(db, tenant.id, [id.old], true));

    id.year = await insert(`INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026', '2026-06-01', '2027-05-01', true)`);
    for (const [key, role] of [
      ['admin', 'SCHOOL_ADMIN'], ['asha', 'SUBJECT_TEACHER'], ['exam', 'EXAM_COORDINATOR'],
      ['accounts', 'ACCOUNTS_STAFF'], ['old', 'EXAM_COORDINATOR'], ['nologin', 'SUBJECT_TEACHER'],
    ] as const) {
      const hasLogin = key !== 'nologin';
      if (hasLogin) {
        await sql.query(
          `INSERT INTO saas_core.auth_users (id, name, email, role, tenant_id) VALUES ($1, $2, $3, $4, $5)`,
          [login(key), key, `${login(key)}@school.test`, role, tenant.id],
        );
      }
      id[key] = await insert(
        `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
         VALUES ($1, $2, $2, $3, 'Staff', $4)`,
        [hasLogin ? login(key) : null, key, `${key}@school.test`, role],
      );
    }
    for (const section of ['A', 'B']) {
      id[section] = await insert(`INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', $2)`, [id.year, section]);
    }
    id.mat = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'Maths')`);
    id.sci = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'Science')`);
  });

  afterAll(async () => {
    await sql?.query('DELETE FROM saas_core.auth_users WHERE tenant_id = $1', [tenant.id]).catch(() => {});
    await sql?.end();
    await closePools?.();
    await dropTestSchema(TEST_DATABASE_URL!, SCHEMA);
  });

  it('gives and takes teacher roles with the class and the subject', async () => {
    await teach('asha');
    await master.assignClassTeacher(tenant, id.A!, id.asha!);
    expect(await rolesOf('asha')).toEqual(['CLASS_TEACHER', 'SUBJECT_TEACHER']);

    // The exam coordinator takes over the class and the subject.
    await master.assignClassTeacher(tenant, id.A!, id.exam!);
    expect(await rolesOf('asha')).toEqual(['SUBJECT_TEACHER']);
    await teach('exam');
    expect(await rolesOf('exam')).toEqual(['EXAM_COORDINATOR', 'CLASS_TEACHER', 'SUBJECT_TEACHER']);
    expect((await master.listStaff(tenant)).find((s) => s.id === id.exam)?.secondaryRoles).toEqual(['CLASS_TEACHER', 'SUBJECT_TEACHER']);

    const [mapping] = await master.listSubjectAssignments(tenant, { staffId: id.exam });
    await master.deleteSubjectAssignment(tenant, mapping!.id);
    expect(await rolesOf('exam')).toEqual(['EXAM_COORDINATOR', 'CLASS_TEACHER']);
  });

  it('switches extra roles on and off, and records who did it', async () => {
    await master.setExtraRoles(tenant, id.asha!, ['EXAM_COORDINATOR'], actor('admin'));
    expect(await rolesOf('asha')).toEqual(['SUBJECT_TEACHER', 'EXAM_COORDINATOR']);
    await teach('asha', 'sci'); // a new subject keeps the extra role
    await master.setExtraRoles(tenant, id.asha!, ['ACADEMIC_COORDINATOR'], actor('admin'));
    expect(await rolesOf('asha')).toEqual(['SUBJECT_TEACHER', 'ACADEMIC_COORDINATOR']);

    const roles = await master.getStaffRoles(tenant, id.asha!, login('admin'));
    expect(roles).toMatchObject({
      extraRoles: ['ACADEMIC_COORDINATOR'],
      teaches: [{ className: '10-A', subjectName: 'Science' }],
      classTeacherOf: [],
      locked: null,
    });
    expect(roles.history.map(({ changedBy, added, removed }) => ({ changedBy, added, removed }))).toEqual([
      { changedBy: 'admin', added: ['ACADEMIC_COORDINATOR'], removed: ['EXAM_COORDINATOR'] },
      { changedBy: 'admin', added: ['EXAM_COORDINATOR'], removed: [] },
    ]);
  });

  it('refuses your own roles, other kinds of staff and people without a login', async () => {
    const give = (key: string, by = actor('admin')) => master.setExtraRoles(tenant, id[key]!, ['EXAM_COORDINATOR'], by);
    await expect(give('asha', actor('asha', 'SUB_ADMIN'))).rejects.toMatchObject({ statusCode: 403 });
    await expect(give('accounts')).rejects.toMatchObject({ statusCode: 400 });
    await expect(give('nologin')).rejects.toMatchObject({ statusCode: 400 });
    expect(await rolesOf('accounts')).toEqual(['ACCOUNTS_STAFF']);
  });

  it('brings staff who were mapped before this feature up to date, and only adds roles', async () => {
    await sql.query(
      `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
      [id.year, id.B, id.mat, id.old],
    );
    await sync();
    await sync();
    expect(await rolesOf('old')).toEqual(['EXAM_COORDINATOR', 'SUBJECT_TEACHER']);
  });

  it('takes the roles away when the class is deleted', async () => {
    await master.assignClassTeacher(tenant, id.B!, id.old!);
    await master.deleteClass(tenant, id.B!);
    expect(await rolesOf('old')).toEqual(['EXAM_COORDINATOR']);
  });
});
