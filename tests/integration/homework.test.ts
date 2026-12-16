import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles, isValidRole } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import {
  cleanDisplayName,
  schoolToday,
  type HomeworkService,
} from '../../src/modules/homework/homework.service.js';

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
const HW_ID = '44444444-4444-4444-8444-444444444444';
const SUB_ID = '55555555-5555-4555-8555-555555555555';
const FILE_ID = '66666666-6666-4666-8666-666666666666';

const tenant: TenantContext = {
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

/** The test session header carries the role name. */
const sessionResolver: SessionResolver = {
  async getSession(headers) {
    const role = headers.get('x-test-session');
    if (!role || !isValidRole(role)) return null;
    return {
      user: {
        id: `u-${role}`,
        email: 'user@school.test',
        name: role,
        image: null,
        role,
        secondaryRoles: [],
        effectiveRoles: getEffectiveRoles(role),
        tenantId: TENANT_ID,
        isActive: true,
      },
      session: { id: 's', expiresAt: new Date(Date.now() + 3_600_000) },
    };
  },
};

function build() {
  const service = {
    getStudentFeed: vi.fn(async () => ({ pendingCount: 0, overdueCount: 0, items: [] })),
    submit: vi.fn(async () => ({ id: SUB_ID })),
    listTargets: vi.fn(async () => []),
    createHomework: vi.fn(async () => ({ id: HW_ID })),
    reviewSubmission: vi.fn(async () => ({ id: SUB_ID })),
  };
  const app = createApp({
    env: testEnv,
    tenantRepository: {
      findBySlug: async () => tenant,
      findByCustomDomain: async () => null,
    },
    homeworkService: service as unknown as HomeworkService,
    checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
    rateLimitStore: new InMemoryRateLimitStore(),
    sessionResolver,
  });
  const call = (role: string, method: string, path: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        'X-Tenant-Slug': 'st-marys',
        'x-test-session': role,
        ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
  return { service, call };
}

describe('Homework routes', () => {
  it('reads text, files and kept files from a multipart submission', async () => {
    const { service, call } = build();
    const form = new FormData();
    form.append('submissionText', '  x = 3  ');
    form.append('baseAttemptNumber', '1');
    form.append('keepFileIds', FILE_ID);
    form.append('files', new File(['%PDF-1.4'], 'page.pdf', { type: 'application/pdf' }));

    expect((await call('STUDENT', 'POST', `/student/homework/${HW_ID}/submit`, form)).status).toBe(200);
    expect(service.submit).toHaveBeenCalledWith(
      tenant,
      'u-STUDENT',
      HW_ID,
      { submissionText: 'x = 3', keepFileIds: [FILE_ID], baseAttemptNumber: 1 },
      [expect.objectContaining({ fileName: 'page.pdf', contentType: 'application/pdf' })],
    );
  });

  it('keeps students and teachers on their own side', async () => {
    const { call } = build();
    expect((await call('STUDENT', 'GET', '/student/homework')).status).toBe(200);
    expect((await call('STUDENT', 'GET', '/teachers/homework/targets')).status).toBe(403);
    expect((await call('PARENT', 'GET', '/student/homework')).status).toBe(403);
    expect((await call('SUBJECT_TEACHER', 'GET', '/teachers/homework/targets')).status).toBe(200);
    expect((await call('SUBJECT_TEACHER', 'GET', '/student/homework')).status).toBe(403);
    expect((await call('ACCOUNTS_STAFF', 'GET', '/teachers/homework/targets')).status).toBe(403);
    expect((await call('NOBODY', 'GET', '/student/homework')).status).toBe(401);
  });

  it('rejects unsafe links, unreal dates and returns without feedback', async () => {
    const { service, call } = build();
    const homework = {
      classId: HW_ID,
      subjectId: HW_ID,
      title: 'Worksheet',
      description: 'Complete problems 1 to 5',
      dueDate: '2099-01-01',
    };
    const create = (extra: object) =>
      call('SUBJECT_TEACHER', 'POST', '/teachers/homework', { ...homework, ...extra });
    expect((await create({ maxMarks: 10 })).status).toBe(201);
    expect((await create({ dueDate: '2099-02-31' })).status).toBe(400);
    expect((await create({ maxMarks: 0 })).status).toBe(400);
    // eslint-disable-next-line no-script-url
    expect((await create({ attachmentUrl: 'javascript:alert(1)' })).status).toBe(400);

    const review = (body: object) =>
      call('SUBJECT_TEACHER', 'PUT', `/teachers/homework/${HW_ID}/submissions/${SUB_ID}/review`, body);
    expect((await review({ decision: 'returned', attemptNumber: 1, feedback: ' ' })).status).toBe(400);
    expect((await review({ decision: 'reviewed', attemptNumber: 1, marksObtained: 8.5 })).status).toBe(200);
    expect(service.reviewSubmission).toHaveBeenCalledTimes(1);
  });
});

describe('Homework helpers', () => {
  it('uses the school day, not the UTC day', () => {
    const at = new Date('2026-07-01T19:00:00Z'); // 00:30 on 2 July in India
    expect(schoolToday('Asia/Kolkata', at)).toBe('2026-07-02');
    expect(schoolToday('UTC', at)).toBe('2026-07-01');
    expect(schoolToday('Not/AZone', at)).toBe('2026-07-01');
  });

  it('keeps readable file names but drops paths and hidden characters', () => {
    expect(cleanDisplayName('C:\\photos\\गणित पेज 1.jpg')).toBe('गणित पेज 1.jpg');
    expect(cleanDisplayName('bad\u202Egpj.exe\n')).toBe('badgpj.exe');
    expect(cleanDisplayName('../../')).toBe('homework-file');
  });
});
