import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { ForbiddenError } from '../../src/lib/errors.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { PortalsService } from '../../src/modules/portals/portals.service.js';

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
const CLASS_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const HW_ID = '44444444-4444-4444-8444-444444444444';
const CHILD_OWNED = '55555555-5555-4555-8555-555555555551';
const CHILD_OTHER = '55555555-5555-4555-8555-555555555552';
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
  features: {
    ai_smart_notes: true,
    gamification: true,
    digital_library: false, // Intentionally disabled to verify feature flag guard
  },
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
    if (token === 'student') {
      return {
        user: {
          id: 'u-student',
          email: 'student@school.test',
          name: 'Arjun',
          image: null,
          role: 'STUDENT',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('STUDENT'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-stu', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'parent') {
      return {
        user: {
          id: 'u-parent',
          email: 'parent@school.test',
          name: 'Ramesh',
          image: null,
          role: 'PARENT',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('PARENT'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-par', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'teacher') {
      return {
        user: {
          id: 'u-teacher',
          email: 'teacher@school.test',
          name: 'Teacher',
          image: null,
          role: 'CLASS_TEACHER',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('CLASS_TEACHER'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-tch', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    return null;
  },
};

function createMockPortalsService(): PortalsService {
  return {
    async createHomework(_t, input, actor) {
      return {
        id: HW_ID,
        classId: input.classId,
        subjectId: input.subjectId,
        assignedByUserId: actor,
        title: input.title,
        description: input.description,
        attachmentUrl: input.attachmentUrl ?? null,
        dueDate: input.dueDate,
        createdAt: NOW,
      };
    },
    async awardBadge(_t, input, actor) {
      return {
        id: '66666666-6666-4666-8666-666666666666',
        studentId: input.studentId,
        badgeCode: input.badgeCode,
        title: input.title,
        description: input.description ?? null,
        icon: input.icon ?? null,
        awardedByUserId: actor,
        awardedAt: NOW,
      };
    },
    async getStudentDashboard() {
      return {
        profile: {
          id: CHILD_OWNED,
          admissionNumber: 'ADM-01',
          rollNumber: '10A-01',
          fullName: 'Arjun',
          photoUrl: null,
          bloodGroup: 'O+',
        },
        classInfo: { id: CLASS_ID, gradeName: '10', section: 'A', classTeacherName: 'Meena' },
        subjectTeachers: [{ subjectId: SUBJECT_ID, subjectName: 'Maths', teacherName: 'Meena' }],
        timetable: [],
      };
    },
    async getStudentHomework() {
      return {
        pendingCount: 1,
        overdueCount: 1,
        items: [
          {
            id: HW_ID,
            subjectId: SUBJECT_ID,
            subjectName: 'Maths',
            title: 'Quadratic Exercises',
            description: 'Solve Q1 to Q10',
            attachmentUrl: null,
            dueDate: '2026-07-01',
            submissionStatus: 'pending',
            isOverdue: true,
            submittedAt: null,
            teacherFeedback: null,
          },
        ],
      };
    },
    async submitHomework(_t, _u, homeworkId, input) {
      return {
        id: '77777777-7777-4777-8777-777777777777',
        homeworkId,
        studentId: CHILD_OWNED,
        status: 'submitted',
        submissionText: input.submissionText ?? null,
        attachmentUrl: input.attachmentUrl ?? null,
        submittedAt: NOW,
        teacherFeedback: null,
        reviewedAt: null,
      };
    },
    async getStudentProgress() {
      return {
        overallAveragePercentage: 78.5,
        subjectTrends: [],
        recentExams: [],
      };
    },
    async createStudentDoubt(_t, _u, input) {
      return {
        id: '88888888-8888-4888-8888-888888888888',
        studentId: CHILD_OWNED,
        classId: CLASS_ID,
        subjectId: input.subjectId,
        assignedStaffId: '99999999-9999-4999-8999-999999999999',
        chapterTopic: input.chapterTopic ?? null,
        question: input.question,
        status: 'pending',
        answer: null,
        resolvedByUserId: null,
        resolvedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async listStudentDoubts() {
      return [];
    },
    async getStudentGamification() {
      return { totalBadges: 1, badges: [] };
    },
    async getStudentLibrary() {
      return { catalog: [], myLoans: [] };
    },
    async getStudentAiNotes() {
      return [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          studentId: CHILD_OWNED,
          examId: null,
          subjectId: SUBJECT_ID,
          chapterTopic: 'Quadratic Equations',
          targetBucket: 'weak',
          summaryKeywords: ['Discriminant', 'Roots'],
          shortAnswers: [{ question: 'What is D?', answer: 'b^2 - 4ac' }],
          bulletFlowchart: ['Identify a, b, c -> Compute D -> Apply formula'],
          hotsQuestions: [],
          referenceLinks: [],
          generatedAt: NOW,
        },
      ];
    },
    async listParentChildren() {
      return [
        {
          id: CHILD_OWNED,
          admissionNumber: 'ADM-01',
          rollNumber: '10A-01',
          fullName: 'Arjun',
          photoUrl: null,
          classId: CLASS_ID,
          gradeName: '10',
          section: 'A',
        },
      ];
    },
    async getChildOverview(_t, _p, studentId) {
      if (studentId !== CHILD_OWNED) {
        throw new ForbiddenError('You can only access records for your own children');
      }
      return {
        child: {
          id: CHILD_OWNED,
          admissionNumber: 'ADM-01',
          rollNumber: '10A-01',
          fullName: 'Arjun',
          photoUrl: null,
          classId: CLASS_ID,
          gradeName: '10',
          section: 'A',
          classTeacherName: 'Meena',
        },
        todayAttendance: { date: '2026-07-15', status: 'present' },
        pendingHomeworkCount: 1,
        recentMarks: [],
        latestBehavior: { category: 'discipline', rating: 5, notes: 'Great', ratedOn: '2026-07-15' },
      };
    },
    async getChildAttendanceAndActivity() {
      return {
        summary: {
          totalDays: 20,
          presentDays: 19,
          absentDays: 1,
          lateDays: 0,
          attendancePercentage: 95,
        },
        attendanceHistory: [],
        behaviorRatings: [],
      };
    },
    async getChildNotesAndAlerts() {
      return { teacherNotes: [], schoolAnnouncements: [] };
    },
    async listChildPta() {
      return [];
    },
    async bookChildPta(_t, parentId, studentId, input) {
      if (studentId !== CHILD_OWNED) {
        throw new ForbiddenError('You can only access records for your own children');
      }
      return {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        studentId,
        classId: CLASS_ID,
        requestedByUserId: parentId,
        teacherStaffId: '99999999-9999-4999-8999-999999999999',
        scheduledStart: input.scheduledStart,
        scheduledEnd: input.scheduledEnd,
        status: 'requested',
        parentAgenda: input.parentAgenda,
        meetingNotes: null,
        followUpAction: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
  };
}

describe('Phase 6: Tier 3C (Student Portal) & Tier 3D (Parent Portal)', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      portalsService: createMockPortalsService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('serves Student Portal endpoints, enforces feature flags, and isolates from Parent role', async () => {
    const { app, cleanup } = buildTestApp();
    const studentHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'student',
      'content-type': 'application/json',
    };

    expect((await app.request('/api/v1/student/dashboard', { headers: studentHeaders })).status).toBe(200);
    expect((await app.request('/api/v1/student/homework', { headers: studentHeaders })).status).toBe(200);
    expect((await app.request('/api/v1/student/progress', { headers: studentHeaders })).status).toBe(200);

    // Submit homework
    const subRes = await app.request(`/api/v1/student/homework/${HW_ID}/submit`, {
      method: 'POST',
      headers: studentHeaders,
      body: JSON.stringify({ submissionText: 'Completed all 10 problems' }),
    });
    expect(subRes.status).toBe(200);

    // Post doubt
    const doubtRes = await app.request('/api/v1/student/doubts', {
      method: 'POST',
      headers: studentHeaders,
      body: JSON.stringify({
        subjectId: SUBJECT_ID,
        chapterTopic: 'Quadratics',
        question: 'When are roots imaginary?',
      }),
    });
    expect(doubtRes.status).toBe(201);

    // Enabled feature flag -> 200
    expect((await app.request('/api/v1/student/ai-notes', { headers: studentHeaders })).status).toBe(200);

    // Disabled feature flag (`digital_library: false`) -> 403 FEATURE_DISABLED
    const libRes = await app.request('/api/v1/student/library', { headers: studentHeaders });
    expect(libRes.status).toBe(403);
    const libBody = (await libRes.json()) as { error: { code: string } };
    expect(libBody.error.code).toBe('FEATURE_DISABLED');

    // Student cannot access Parent Portal -> 403
    expect((await app.request('/api/v1/parent/children', { headers: studentHeaders })).status).toBe(403);

    cleanup();
  });

  it('serves Parent Portal 3-second snapshot, PTA booking, and blocks access to other families children', async () => {
    const { app, cleanup } = buildTestApp();
    const parentHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'parent',
      'content-type': 'application/json',
    };

    expect((await app.request('/api/v1/parent/children', { headers: parentHeaders })).status).toBe(200);
    expect(
      (await app.request(`/api/v1/parent/children/${CHILD_OWNED}/overview`, { headers: parentHeaders })).status,
    ).toBe(200);

    // Strict ownership check: another child's UUID -> 403
    expect(
      (await app.request(`/api/v1/parent/children/${CHILD_OTHER}/overview`, { headers: parentHeaders })).status,
    ).toBe(403);

    // Book PTA slot
    const ptaRes = await app.request(`/api/v1/parent/children/${CHILD_OWNED}/pta`, {
      method: 'POST',
      headers: parentHeaders,
      body: JSON.stringify({
        scheduledStart: '2026-07-20T10:00:00.000Z',
        scheduledEnd: '2026-07-20T10:30:00.000Z',
        parentAgenda: 'Discuss Maths improvement plan',
      }),
    });
    expect(ptaRes.status).toBe(201);

    // Parent cannot access Student Portal -> 403
    expect((await app.request('/api/v1/student/dashboard', { headers: parentHeaders })).status).toBe(403);

    // Teacher can create homework for Student Portal
    const hwRes = await app.request('/api/v1/teachers/homework', {
      method: 'POST',
      headers: {
        'X-Tenant-Slug': 'st-marys',
        'x-test-session': 'teacher',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        classId: CLASS_ID,
        subjectId: SUBJECT_ID,
        title: 'Chapter 4 Worksheet',
        description: 'Complete problems 1-5 in notebook.',
        dueDate: '2026-07-22',
      }),
    });
    expect(hwRes.status).toBe(201);

    cleanup();
  });
});
