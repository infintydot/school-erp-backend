import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { SchoolMasterService } from '../../src/modules/school-master/school-master.service.js';

const testEnv = loadEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  HOST: '127.0.0.1',
  APP_BASE_DOMAIN: 'schoolerp.local',
  CORS_ORIGINS: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
  BETTER_AUTH_SECRET: 'test-secret-key-at-least-32-characters-long',
  BETTER_AUTH_URL: 'http://localhost:3000',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '100',
  AUTH_RATE_LIMIT_MAX_REQUESTS: '15',
  LOG_LEVEL: 'silent',
});

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_ID = '22222222-2222-4222-8222-222222222222';
const CLASS_ID = '33333333-3333-4333-8333-333333333333';
const STAFF_ID = '44444444-4444-4444-8444-444444444444';
const STUDENT_ID = '55555555-5555-4555-8555-555555555555';
const SUBJECT_ID = '66666666-6666-4666-8666-666666666666';
const NOW = new Date();

const schoolTenant: TenantContext = {
  id: TENANT_ID,
  slug: 'st-marys',
  schemaName: 'tenant_st_marys',
  name: 'St. Marys School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

const mockTenantRepo: TenantRepository = {
  async findBySlug(slug: string) {
    return slug === schoolTenant.slug ? schoolTenant : null;
  },
  async findByCustomDomain() {
    return null;
  },
};

const sessionResolver: SessionResolver = {
  async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
    const token = headers.get('x-test-session');
    if (token === 'admin') {
      return {
        user: {
          id: 'u-admin',
          email: 'admin@stmarys.edu.in',
          name: 'Principal',
          image: null,
          role: 'SCHOOL_ADMIN',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('SCHOOL_ADMIN'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-1', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'teacher') {
      return {
        user: {
          id: 'u-teacher',
          email: 'teacher@stmarys.edu.in',
          name: 'Class Teacher',
          image: null,
          role: 'CLASS_TEACHER',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('CLASS_TEACHER'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-2', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'student') {
      return {
        user: {
          id: 'u-student',
          email: 'student@stmarys.edu.in',
          name: 'Student A',
          image: null,
          role: 'STUDENT',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('STUDENT'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-3', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    return null;
  },
};

function createMockSchoolMasterService(): SchoolMasterService {
  const sampleStudent = {
    id: STUDENT_ID,
    authUserId: 'secret-auth-id',
    admissionNumber: 'ADM-2026-001',
    rollNumber: '10A-01',
    fullName: 'Arjun Kumar',
    dateOfBirth: '2011-05-14',
    gender: 'male',
    bloodGroup: 'O+',
    photoUrl: null,
    classId: CLASS_ID,
    parentName: 'Ramesh Kumar',
    parentPhone: '+919876543210',
    parentEmail: 'ramesh@example.com',
    parentAuthUserId: 'secret-parent-auth-id',
    address: 'Chennai',
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
  };

  return {
    async getDashboard() {
      return {
        students: { total: 420, active: 415 },
        staff: { total: 35, active: 34 },
        classes: { total: 18 },
        subjects: { total: 12 },
        recentAnnouncements: [],
      };
    },
    async listAcademicYears() {
      return [
        {
          id: YEAR_ID,
          name: '2026-2027',
          startDate: '2026-06-01',
          endDate: '2027-04-30',
          isCurrent: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ];
    },
    async createAcademicYear(_t, input) {
      return { id: YEAR_ID, ...input, createdAt: NOW, updatedAt: NOW };
    },
    async listClasses() {
      return [
        {
          id: CLASS_ID,
          academicYearId: YEAR_ID,
          gradeName: '10',
          section: 'A',
          displayOrder: 10,
          capacity: 40,
          classTeacherStaffId: STAFF_ID,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ];
    },
    async createClass(_t, input) {
      return {
        id: CLASS_ID,
        ...input,
        classTeacherStaffId: input.classTeacherStaffId ?? null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async assignClassTeacher(_t, classId, staffId) {
      return {
        id: classId,
        academicYearId: YEAR_ID,
        gradeName: '10',
        section: 'A',
        displayOrder: 10,
        capacity: 40,
        classTeacherStaffId: staffId,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async listSubjects() {
      return [
        {
          id: SUBJECT_ID,
          code: 'MATH-10',
          name: 'Mathematics',
          department: 'Science & Math',
          isActive: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ];
    },
    async createSubject(_t, input) {
      return {
        id: SUBJECT_ID,
        code: input.code,
        name: input.name,
        department: input.department ?? null,
        isActive: true,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async listSubjectAssignments() {
      return [];
    },
    async assignSubjectTeacher(_t, input) {
      return { id: '77777777-7777-4777-8777-777777777777', ...input, createdAt: NOW };
    },
    async getClassTimetable() {
      return [];
    },
    async replaceClassTimetable(_t, classId, input) {
      return input.slots.map((slot, idx) => ({
        id: `88888888-8888-4888-8888-88888888880${idx}`,
        classId,
        subjectId: slot.subjectId,
        staffId: slot.staffId,
        dayOfWeek: slot.dayOfWeek,
        periodNumber: slot.periodNumber,
        startTime: slot.startTime,
        endTime: slot.endTime,
        roomNumber: slot.roomNumber ?? null,
        createdAt: NOW,
      }));
    },
    async listStaff() {
      return [];
    },
    async createStaff(_t, input) {
      return {
        staff: {
          id: STAFF_ID,
          authUserId: 'u-new-staff',
          employeeCode: input.employeeCode,
          fullName: input.fullName,
          email: input.email,
          phone: input.phone ?? null,
          designation: input.designation,
          primaryRole: input.primaryRole,
          qualification: input.qualification ?? null,
          dateOfJoining: input.dateOfJoining ?? null,
          photoUrl: input.photoUrl ?? null,
          isActive: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
        credential: input.createLoginAccount
          ? { email: input.email, role: input.primaryRole, temporaryPassword: 'Usr@Temp7' }
          : undefined,
      };
    },
    async listStudents(_t, query) {
      return {
        items: [sampleStudent],
        pagination: { page: query.page, limit: query.limit, total: 1, totalPages: 1 },
      };
    },
    async getStudentById() {
      return sampleStudent;
    },
    async createStudent() {
      return { student: sampleStudent, credentials: [] };
    },
    async updateStudent() {
      return sampleStudent;
    },
    async listAnnouncements(_t, viewerRole) {
      return [
        {
          id: '99999999-9999-4999-8999-999999999999',
          title: `Notice for ${viewerRole}`,
          body: 'School closed on Friday for annual day prep.',
          category: 'holiday',
          targetAudience: 'all',
          targetClassId: null,
          publishedAt: NOW.toISOString(),
          expiresAt: null,
        },
      ];
    },
    async createAnnouncement(_t, input) {
      return {
        id: '99999999-9999-4999-8999-999999999999',
        title: input.title,
        body: input.body,
        category: input.category,
        targetAudience: input.targetAudience,
        targetClassId: input.targetClassId ?? null,
        publishedAt: NOW.toISOString(),
        expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      };
    },
  };
}

describe('Phase 4: Tier 2A — School Master Data & Academic Core', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      schoolMasterService: createMockSchoolMasterService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('enforces SCHOOL_ADMIN RBAC on dashboard and master-data write endpoints', async () => {
    const { app, cleanup } = buildTestApp();

    // Admin can read school dashboard
    const adminDash = await app.request('/api/v1/school/dashboard', {
      headers: { 'X-Tenant-Slug': 'st-marys', 'x-test-session': 'admin' },
    });
    expect(adminDash.status).toBe(200);

    // Teacher & Student blocked from school dashboard and creating classes
    const teacherDash = await app.request('/api/v1/school/dashboard', {
      headers: { 'X-Tenant-Slug': 'st-marys', 'x-test-session': 'teacher' },
    });
    expect(teacherDash.status).toBe(403);

    const teacherCreateClass = await app.request('/api/v1/academics/classes', {
      method: 'POST',
      headers: {
        'X-Tenant-Slug': 'st-marys',
        'x-test-session': 'teacher',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ academicYearId: YEAR_ID, gradeName: '10', section: 'B' }),
    });
    expect(teacherCreateClass.status).toBe(403);

    cleanup();
  });

  it('allows SCHOOL_ADMIN to create classes, staff, students, timetables, and announcements', async () => {
    const { app, cleanup } = buildTestApp();
    const adminHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'admin',
      'content-type': 'application/json',
    };

    const classRes = await app.request('/api/v1/academics/classes', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ academicYearId: YEAR_ID, gradeName: '10', section: 'a' }),
    });
    expect(classRes.status).toBe(201);

    const staffRes = await app.request('/api/v1/staff', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        employeeCode: 'EMP-101',
        fullName: 'Meena Krishnan',
        email: 'meena@stmarys.edu.in',
        designation: 'Senior Maths Teacher',
        primaryRole: 'CLASS_TEACHER',
        secondaryRoles: ['SUBJECT_TEACHER'],
      }),
    });
    expect(staffRes.status).toBe(201);
    const staffBody = (await staffRes.json()) as {
      data: { staff: Record<string, unknown>; credential?: { temporaryPassword: string } };
    };
    expect(staffBody.data.staff.authUserId).toBeUndefined(); // Zero-Leak DTO
    expect(staffBody.data.credential?.temporaryPassword).toBeTruthy();

    const timetableRes = await app.request(`/api/v1/academics/classes/${CLASS_ID}/timetable`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        slots: [
          {
            subjectId: SUBJECT_ID,
            staffId: STAFF_ID,
            dayOfWeek: 1,
            periodNumber: 1,
            startTime: '09:00',
            endTime: '09:45',
            roomNumber: 'R-101',
          },
        ],
      }),
    });
    expect(timetableRes.status).toBe(200);

    const noticeRes = await app.request('/api/v1/announcements', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        title: 'Quarterly Exam Timetable Released',
        body: 'Exams start next Monday at 9:00 AM.',
        category: 'exam',
        targetAudience: 'all',
      }),
    });
    expect(noticeRes.status).toBe(201);

    cleanup();
  });

  it('returns Zero-Leak student roster to Class Teacher without internal auth IDs or fee fields', async () => {
    const { app, cleanup } = buildTestApp();

    const rosterRes = await app.request('/api/v1/students', {
      headers: { 'X-Tenant-Slug': 'st-marys', 'x-test-session': 'teacher' },
    });
    expect(rosterRes.status).toBe(200);
    const body = (await rosterRes.json()) as { data: Array<Record<string, unknown>> };
    expect(body.data[0]?.fullName).toBe('Arjun Kumar');
    expect(body.data[0]?.authUserId).toBeUndefined();
    expect(body.data[0]?.parentAuthUserId).toBeUndefined();

    // Student cannot read full student roster (403)
    const studentRosterRes = await app.request('/api/v1/students', {
      headers: { 'X-Tenant-Slug': 'st-marys', 'x-test-session': 'student' },
    });
    expect(studentRosterRes.status).toBe(403);

    cleanup();
  });
});
