import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { TeachersService } from '../../src/modules/teachers/teachers.service.js';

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
const SUBJECT_ID = '44444444-4444-4444-8444-444444444444';
const STUDENT_1 = '55555555-5555-4555-8555-555555555551';
const STUDENT_2 = '55555555-5555-4555-8555-555555555552';
const EXAM_ID = '66666666-6666-4666-8666-666666666666';
const TICKET_ID = '77777777-7777-4777-8777-777777777777';
const TOPIC_ID = '88888888-8888-4888-8888-888888888888';
const PTA_ID = '99999999-9999-4999-8999-999999999999';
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
  features: { ai_smart_notes: true },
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
    if (token === 'class-teacher') {
      return {
        user: {
          id: 'u-ct',
          email: 'ct@school.test',
          name: 'Class Teacher',
          image: null,
          role: 'CLASS_TEACHER',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('CLASS_TEACHER'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-ct', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    const otherRole = ({ student: 'STUDENT', parent: 'PARENT', coordinator: 'ACADEMIC_COORDINATOR' } as const)[token ?? ''];
    if (otherRole) {
      return {
        user: {
          id: `u-${token}`,
          email: `${token}@school.test`,
          name: otherRole,
          image: null,
          role: otherRole,
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles(otherRole),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: `s-${token}`, expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'dual-teacher') {
      return {
        user: {
          id: 'u-dual',
          email: 'dual@school.test',
          name: 'Dual Teacher',
          image: null,
          role: 'CLASS_TEACHER',
          secondaryRoles: ['SUBJECT_TEACHER'],
          effectiveRoles: getEffectiveRoles('CLASS_TEACHER', ['SUBJECT_TEACHER']),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-dual', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'subject-teacher') {
      return {
        user: {
          id: 'u-st',
          email: 'st@school.test',
          name: 'Subject Teacher',
          image: null,
          role: 'SUBJECT_TEACHER',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('SUBJECT_TEACHER'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-st', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    return null;
  },
};

function createMockTeachersService(): TeachersService {
  return {
    async markBulkAttendance(_t, input) {
      const absentStudentIds = input.entries
        .filter((e) => e.status === 'absent')
        .map((e) => e.studentId);
      return {
        classId: input.classId,
        attendanceDate: input.attendanceDate,
        totalMarked: input.entries.length,
        presentCount: input.entries.filter((e) => e.status === 'present').length,
        absentCount: absentStudentIds.length,
        lateCount: 0,
        excusedCount: 0,
        absentStudentIds,
      };
    },
    async getClassAttendance() {
      return [];
    },
    async getAttendanceSheet(_t, classId) {
      return {
        classId, className: '10-A', date: '2026-07-15', taker: null,
        canMark: true, isBackup: false, marked: false, students: [],
      };
    },
    async getTeachingDay() {
      return { date: '2026-07-15', classes: [], today: [], upcomingCovers: [] };
    },
    async getTeachingRoster(_t, classId, subjectId) {
      return { classId, subjectId, className: '10-A', subjectName: 'Science', students: [] };
    },
    async createParentBroadcast(_t, input, actor) {
      return {
        id: '10101010-1010-4010-8010-101010101010',
        classId: input.classId,
        title: input.title,
        message: input.message,
        dueDate: input.dueDate ?? null,
        sentByUserId: actor.userId,
        createdAt: NOW,
      };
    },
    async listClassBroadcasts() {
      return [];
    },
    async createBehaviorRating(_t, input, actor) {
      return {
        id: '20202020-2020-4020-8020-202020202020',
        studentId: input.studentId,
        classId: input.classId,
        category: input.category,
        rating: input.rating,
        notes: input.notes ?? null,
        ratedByUserId: actor.userId,
        ratedOn: input.ratedOn,
        createdAt: NOW,
      };
    },
    async listStudentBehaviorRatings() {
      return [];
    },
    async listPtaAppointments() {
      return [];
    },
    async updatePtaAppointment(_t, id, input) {
      return {
        id,
        studentId: STUDENT_1,
        classId: CLASS_ID,
        requestedByUserId: 'u-parent',
        teacherStaffId: '12121212-1212-4212-8212-121212121212',
        scheduledStart: NOW,
        scheduledEnd: NOW,
        status: input.status,
        parentAgenda: 'Discuss exam prep',
        meetingNotes: input.meetingNotes ?? null,
        followUpAction: input.followUpAction ?? null,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async createExam(_t, input, actor) {
      return {
        id: EXAM_ID,
        academicYearId: input.academicYearId,
        classId: input.classId,
        subjectId: input.subjectId,
        title: input.title,
        examType: input.examType,
        examDate: input.examDate,
        maxMarks: input.maxMarks,
        chapterTopic: input.chapterTopic ?? null,
        createdByUserId: actor.userId,
        createdAt: NOW,
      };
    },
    async listExams() {
      return [];
    },
    async enterBulkMarks(_t, examId) {
      return {
        examId,
        totalEntered: 2,
        absentCount: 0,
        clearedCount: 0,
        bucketCounts: { weak: 1, average: 0, good: 0, high: 1 },
        weakStudentIds: [STUDENT_1],
        highStudentIds: [STUDENT_2],
      };
    },
    async getExamBucketing(_t, examId) {
      return {
        exam: {
          id: examId,
          title: 'Unit Test 1',
          examType: 'monthly',
          examDate: '2026-07-15',
          maxMarks: 100,
          chapterTopic: 'Quadratic Equations',
        },
        stats: { totalStudents: 2, absentCount: 0, averagePercentage: 65, highestMarks: 95, lowestMarks: 35 },
        buckets: {
          weak: [{ studentId: STUDENT_1, fullName: 'Arjun', rollNumber: '01', marksObtained: 35, percentage: 35 }],
          average: [],
          good: [],
          high: [{ studentId: STUDENT_2, fullName: 'Priya', rollNumber: '02', marksObtained: 95, percentage: 95 }],
        },
      };
    },
    async listDoubtQueue() {
      return [];
    },
    async resolveDoubtTicket(_t, ticketId, input, actor) {
      return {
        id: ticketId,
        studentId: STUDENT_1,
        classId: CLASS_ID,
        subjectId: SUBJECT_ID,
        assignedStaffId: null,
        chapterTopic: 'Quadratic Equations',
        question: 'How to factorize?',
        status: 'resolved',
        answer: input.answer,
        resolvedByUserId: actor.userId,
        resolvedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async getSyllabusProgress() {
      return {
        totalTopics: 2,
        completedTopics: 1,
        inProgressTopics: 1,
        pendingTopics: 0,
        completionPercentage: 50,
        topics: [],
      };
    },
    async createSyllabusTopic(_t, input, actor) {
      return {
        id: TOPIC_ID,
        academicYearId: input.academicYearId,
        classId: input.classId,
        subjectId: input.subjectId,
        chapterNumber: input.chapterNumber,
        title: input.title,
        description: input.description ?? null,
        status: 'pending',
        targetDate: input.targetDate ?? null,
        completedAt: null,
        updatedByUserId: actor,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async updateSyllabusTopic(_t, topicId, input, actor) {
      return {
        id: topicId,
        academicYearId: YEAR_ID,
        classId: CLASS_ID,
        subjectId: SUBJECT_ID,
        chapterNumber: 1,
        title: 'Algebra',
        description: null,
        status: input.status,
        targetDate: null,
        completedAt: input.status === 'completed' ? NOW : null,
        updatedByUserId: actor,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
  };
}

describe('Phase 5: Tier 3A (Class Teacher) & Tier 3B (Subject Teacher)', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      teachersService: createMockTeachersService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('allows Class Teacher to mark bulk attendance, broadcast, rate behavior (1-5), and manage PTA', async () => {
    const { app, cleanup } = buildTestApp();
    const headers = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'class-teacher',
      'content-type': 'application/json',
    };

    const attRes = await app.request('/api/v1/teachers/attendance/bulk', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        classId: CLASS_ID,
        attendanceDate: '2026-07-15',
        entries: [
          { studentId: STUDENT_1, status: 'present' },
          { studentId: STUDENT_2, status: 'absent', remarks: 'Fever' },
        ],
      }),
    });
    expect(attRes.status).toBe(200);
    const attBody = (await attRes.json()) as { data: { absentStudentIds: string[] } };
    expect(attBody.data.absentStudentIds).toEqual([STUDENT_2]);

    // Invalid 6-star rating rejected with 400
    const badRating = await app.request('/api/v1/teachers/behavior', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        studentId: STUDENT_1,
        classId: CLASS_ID,
        category: 'discipline',
        rating: 6,
        ratedOn: '2026-07-15',
      }),
    });
    expect(badRating.status).toBe(400);

    // Valid 5-star rating accepted
    const goodRating = await app.request('/api/v1/teachers/behavior', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        studentId: STUDENT_1,
        classId: CLASS_ID,
        category: 'discipline',
        rating: 5,
        notes: 'Very attentive in class',
        ratedOn: '2026-07-15',
      }),
    });
    expect(goodRating.status).toBe(201);

    // PTA approval
    const ptaRes = await app.request(`/api/v1/teachers/pta/${PTA_ID}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'approved', meetingNotes: 'Confirmed slot' }),
    });
    expect(ptaRes.status).toBe(200);

    // Class Teachers may enter marks; the service limits them to their own class.
    const marksRes = await app.request(`/api/v1/teachers/exams/${EXAM_ID}/marks/bulk`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ entries: [{ studentId: STUDENT_1, marksObtained: 80 }] }),
    });
    expect(marksRes.status).toBe(200);

    cleanup();
  });

  it('allows Subject Teacher & Dual-Role Teacher to enter bulk marks, view bucketing, resolve doubts, and track syllabus', async () => {
    const { app, cleanup } = buildTestApp();
    const subjectHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'subject-teacher',
      'content-type': 'application/json',
    };

    const marksRes = await app.request(`/api/v1/teachers/exams/${EXAM_ID}/marks/bulk`, {
      method: 'PUT',
      headers: subjectHeaders,
      body: JSON.stringify({
        entries: [
          { studentId: STUDENT_1, marksObtained: 35 },
          { studentId: STUDENT_2, marksObtained: 95 },
        ],
      }),
    });
    expect(marksRes.status).toBe(200);
    const marksBody = (await marksRes.json()) as { data: { weakStudentIds: string[]; highStudentIds: string[] } };
    expect(marksBody.data.weakStudentIds).toEqual([STUDENT_1]);
    expect(marksBody.data.highStudentIds).toEqual([STUDENT_2]);

    const bucketRes = await app.request(`/api/v1/teachers/exams/${EXAM_ID}/bucketing`, {
      headers: subjectHeaders,
    });
    expect(bucketRes.status).toBe(200);

    const doubtRes = await app.request(`/api/v1/teachers/doubts/${TICKET_ID}/resolve`, {
      method: 'PATCH',
      headers: subjectHeaders,
      body: JSON.stringify({ answer: 'Split the middle term into two factors whose product equals a*c.' }),
    });
    expect(doubtRes.status).toBe(200);

    const syllabusRes = await app.request(`/api/v1/teachers/syllabus/${TOPIC_ID}`, {
      method: 'PATCH',
      headers: subjectHeaders,
      body: JSON.stringify({ status: 'completed' }),
    });
    expect(syllabusRes.status).toBe(200);

    // Dual-role Class Teacher + Subject Teacher can do BOTH attendance AND marks seamlessly
    const dualMarksRes = await app.request(`/api/v1/teachers/exams/${EXAM_ID}/marks/bulk`, {
      method: 'PUT',
      headers: {
        'X-Tenant-Slug': 'st-marys',
        'x-test-session': 'dual-teacher',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ entries: [{ studentId: STUDENT_1, marksObtained: 35 }] }),
    });
    expect(dualMarksRes.status).toBe(200);

    cleanup();
  });

  it('keeps a class register away from students and parents', async () => {
    const { app, cleanup } = buildTestApp();
    const statusFor = async (session: string) =>
      (
        await app.request(`/api/v1/teachers/attendance?classId=${CLASS_ID}&date=2026-07-15`, {
          headers: { 'X-Tenant-Slug': 'st-marys', 'x-test-session': session },
        })
      ).status;
    expect(await statusFor('student')).toBe(403);
    expect(await statusFor('parent')).toBe(403);
    expect(await statusFor('class-teacher')).toBe(200);
    expect(await statusFor('coordinator')).toBe(200);
    cleanup();
  });

  it('checks marks and section input before it reaches the service', async () => {
    const { app, cleanup } = buildTestApp();
    const send = (method: string, path: string, body: object) =>
      app.request(`/api/v1/teachers${path}`, {
        method,
        headers: {
          'X-Tenant-Slug': 'st-marys',
          'x-test-session': 'subject-teacher',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const exam = {
      academicYearId: YEAR_ID,
      classId: CLASS_ID,
      subjectId: SUBJECT_ID,
      title: 'Monthly Test',
      examType: 'monthly',
      examDate: '2026-07-15',
    };
    const sections = [
      { label: '1-Mark', marksPerQuestion: 1, questionCount: 10 },
      { label: '5-Mark', marksPerQuestion: 5, questionCount: 4 },
    ];

    const created = await send('POST', '/exams', { ...exam, sections });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { data: { maxMarks: number } }).data.maxMarks).toBe(30);
    expect((await send('POST', '/exams', { ...exam, sections, maxMarks: 50 })).status).toBe(400);
    expect((await send('POST', '/exams', { ...exam, sections: [sections[0], sections[0]] })).status).toBe(400);

    const entry = { studentId: STUDENT_1, marksObtained: 5 };
    const bulk = `/exams/${EXAM_ID}/marks/bulk`;
    expect((await send('PUT', bulk, { entries: [] })).status).toBe(400);
    expect((await send('PUT', bulk, { entries: [entry, entry] })).status).toBe(400);
    cleanup();
  });

  it('counts requests per signed-in person, not per shared school network', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: { ...testEnv, RATE_LIMIT_MAX_REQUESTS: 1 },
      tenantRepository: mockTenantRepo,
      teachersService: createMockTeachersService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    const get = async (session?: string) =>
      (
        await app.request('/api/v1/teachers/exams', {
          headers: {
            'X-Tenant-Slug': 'st-marys',
            'x-forwarded-for': '203.0.113.7',
            ...(session ? { 'x-test-session': session } : {}),
          },
        })
      ).status;

    expect(await get('subject-teacher')).toBe(200);
    expect(await get('class-teacher')).toBe(200);
    expect(await get('subject-teacher')).toBe(429);
    expect(await get()).toBe(401);
    expect(await get()).toBe(429);
    store.dispose();
  });
});
