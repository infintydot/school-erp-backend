import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { OnboardingService } from '../../src/modules/onboarding/onboarding.service.js';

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
const INVITE_ID = '33333333-3333-4333-8333-333333333333';
const REQUEST_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date().toISOString();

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
          email: 'admin@school.test',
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
        session: { id: 's-2', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'student') {
      return {
        user: {
          id: 'u-stu',
          email: 'stu@school.test',
          name: 'Student',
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

function createMockOnboardingService(): OnboardingService {
  return {
    async createInvite(_t, input) {
      return {
        id: INVITE_ID,
        code: input.targetType === 'staff' ? 'STF-ABC123' : 'STU-XYZ789',
        targetType: input.targetType,
        label: input.label,
        classId: input.classId ?? null,
        className: input.classId ? 'Grade 10-A' : null,
        defaultRole: input.defaultRole ?? null,
        maxUses: input.maxUses ?? null,
        usedCount: 0,
        expiresAt: NOW,
        isActive: true,
        createdAt: NOW,
      };
    },
    async listInvites() {
      return [];
    },
    async revokeInvite(_t, inviteId) {
      return {
        id: inviteId,
        code: 'STU-XYZ789',
        targetType: 'student',
        label: 'Grade 10-A',
        classId: CLASS_ID,
        className: 'Grade 10-A',
        defaultRole: null,
        maxUses: 50,
        usedCount: 1,
        expiresAt: NOW,
        isActive: false,
        createdAt: NOW,
      };
    },
    async getPublicInvite(_t, code) {
      return {
        code: code.toUpperCase(),
        targetType: code.startsWith('STF') ? 'staff' : 'student',
        label: 'Grade 10-A Admissions',
        schoolName: schoolTenant.name,
        schoolSlug: schoolTenant.slug,
        classId: CLASS_ID,
        className: 'Grade 10-A',
        defaultRole: null,
        expiresAt: NOW,
      };
    },
    async registerViaInvite(_t, code) {
      return {
        id: REQUEST_ID,
        inviteId: INVITE_ID,
        targetType: code.startsWith('STF') ? 'staff' : 'student',
        classId: CLASS_ID,
        className: 'Grade 10-A',
        status: 'pending',
        applicantName: 'Arjun Kumar',
        applicantEmail: 'parent@example.com',
        payload: { fullName: 'Arjun Kumar' },
        rejectionReason: null,
        reviewedAt: null,
        createdAt: NOW,
      };
    },
    async listRequests() {
      return [];
    },
    async reviewRequest(_t, requestId, input) {
      return {
        id: requestId,
        inviteId: INVITE_ID,
        targetType: 'student',
        classId: CLASS_ID,
        className: 'Grade 10-A',
        status: input.decision,
        applicantName: 'Arjun Kumar',
        applicantEmail: 'parent@example.com',
        payload: { fullName: 'Arjun Kumar' },
        rejectionReason: input.rejectionReason ?? null,
        reviewedAt: NOW,
        createdAt: NOW,
      };
    },
    async bulkApproveRequests(_t, ids) {
      return { approvedIds: ids, failed: [] };
    },
    async bulkImportStaff(_t, input) {
      return {
        total: input.rows.length,
        createdCount: input.rows.length,
        failedCount: 0,
        created: input.rows.map((r, i) => ({
          rowNumber: i + 1,
          employeeCode: r.employeeCode,
          fullName: r.fullName,
          email: r.email,
          temporaryPassword: 'Usr@TempPass7',
        })),
        errors: [],
      };
    },
    async bulkImportStudents(_t, input) {
      return {
        total: input.rows.length,
        createdCount: input.rows.length,
        failedCount: 0,
        created: input.rows.map((r, i) => ({
          rowNumber: i + 1,
          admissionNumber: r.admissionNumber,
          fullName: r.fullName,
          credentials: [],
        })),
        errors: [],
      };
    },
  };
}

describe('Self-Service Onboarding Invites, Approvals & CSV Bulk Import', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      onboardingService: createMockOnboardingService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('allows unauthenticated public invite lookup and self-registration', async () => {
    const { app, cleanup } = buildTestApp();

    const lookupRes = await app.request('/api/v1/onboarding/invites/STU-XYZ789', {
      headers: { 'X-Tenant-Slug': 'st-marys' },
    });
    expect(lookupRes.status).toBe(200);
    const lookupBody = (await lookupRes.json()) as { data: { schoolName: string; targetType: string } };
    expect(lookupBody.data.schoolName).toBe('St. Marys School');
    expect(lookupBody.data.targetType).toBe('student');

    const regRes = await app.request('/api/v1/onboarding/register/STU-XYZ789', {
      method: 'POST',
      headers: { 'X-Tenant-Slug': 'st-marys', 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Arjun Kumar',
        parentName: 'Ramesh Kumar',
        parentPhone: '+919876543210',
        parentEmail: 'ramesh@example.com',
        parentPassword: 'Password123!',
      }),
    });
    expect(regRes.status).toBe(201);

    cleanup();
  });

  it('enforces RBAC across Admin, Class Teacher, and Student for invites, approvals, and CSV imports', async () => {
    const { app, cleanup } = buildTestApp();
    const adminHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'admin',
      'content-type': 'application/json',
    };
    const ctHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'class-teacher',
      'content-type': 'application/json',
    };
    const studentHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'student',
      'content-type': 'application/json',
    };

    // Admin creates invite, reviews request, and runs bulk CSV import
    expect(
      (
        await app.request('/api/v1/onboarding/invites', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ targetType: 'staff', label: 'Teaching Staff 2026' }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await app.request(`/api/v1/onboarding/requests/${REQUEST_ID}/review`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({ decision: 'approved' }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request('/api/v1/onboarding/bulk/staff', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            rows: [
              {
                employeeCode: 'EMP-201',
                fullName: 'Priya S',
                email: 'priya@school.test',
                designation: 'Math Teacher',
                primaryRole: 'SUBJECT_TEACHER',
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    // Class Teacher can create student invite & approve student requests, but cannot bulk import CSV
    expect(
      (
        await app.request('/api/v1/onboarding/invites', {
          method: 'POST',
          headers: ctHeaders,
          body: JSON.stringify({ targetType: 'student', label: '10-A Join', classId: CLASS_ID }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await app.request('/api/v1/onboarding/bulk/students', {
          method: 'POST',
          headers: ctHeaders,
          body: JSON.stringify({ rows: [] }),
        })
      ).status,
    ).toBe(403);

    // Student cannot access onboarding management endpoints
    expect(
      (await app.request('/api/v1/onboarding/requests', { headers: studentHeaders })).status,
    ).toBe(403);

    cleanup();
  });
});
