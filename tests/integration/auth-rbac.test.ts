import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AuthenticatedUser, ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles, type Role } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import {
  attachSessionMiddleware,
  requireFeeAccess,
  requirePermission,
  requireRoles,
  requireSuperAdmin,
  requireTenantSession,
} from '../../src/middleware/auth.js';
import { globalErrorHandler } from '../../src/middleware/error-handler.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import { createTenantResolver } from '../../src/middleware/tenant-resolver.js';
import type { AppEnv } from '../../src/types/hono.js';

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

const schoolA: TenantContext = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'school-a',
  schemaName: 'tenant_school_a',
  name: 'School A',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: { ai_smart_notes: true },
};

const schoolB: TenantContext = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'school-b',
  schemaName: 'tenant_school_b',
  name: 'School B',
  logoUrl: null,
  status: 'active',
  planTier: 'basic',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

const mockTenantRepo: TenantRepository = {
  async findBySlug(slug: string) {
    if (slug === schoolA.slug) return schoolA;
    if (slug === schoolB.slug) return schoolB;
    return null;
  },
  async findByCustomDomain() {
    return null;
  },
};

function makeUser(params: {
  id?: string;
  role: Role;
  secondaryRoles?: Role[];
  tenantId: string | null;
  isActive?: boolean;
}): AuthenticatedUser {
  const secondary = params.secondaryRoles ?? [];
  return {
    id: params.id ?? `user-${params.role.toLowerCase()}`,
    email: `${params.role.toLowerCase()}@school.test`,
    name: `Test ${params.role}`,
    image: null,
    role: params.role,
    secondaryRoles: secondary,
    effectiveRoles: getEffectiveRoles(params.role, secondary),
    tenantId: params.tenantId,
    isActive: params.isActive ?? true,
  };
}

function makeResolver(usersByToken: Record<string, AuthenticatedUser>): SessionResolver {
  return {
    async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
      const token = headers.get('x-test-session');
      if (!token || !usersByToken[token]) return null;
      return {
        user: usersByToken[token],
        session: {
          id: `sess-${token}`,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      };
    },
  };
}

describe('Phase 2: Auth, RBAC, Cross-Tenant & Fee-Isolation Guards', () => {
  const users: Record<string, AuthenticatedUser> = {
    superAdmin: makeUser({ role: 'SUPER_ADMIN', tenantId: null }),
    schoolAAdmin: makeUser({ role: 'SCHOOL_ADMIN', tenantId: schoolA.id }),
    schoolAClassTeacher: makeUser({
      role: 'CLASS_TEACHER',
      secondaryRoles: ['SUBJECT_TEACHER'],
      tenantId: schoolA.id,
    }),
    schoolASubjectTeacher: makeUser({ role: 'SUBJECT_TEACHER', tenantId: schoolA.id }),
    schoolAStudent: makeUser({ role: 'STUDENT', tenantId: schoolA.id }),
    schoolAParent: makeUser({ role: 'PARENT', tenantId: schoolA.id }),
    inactiveUser: makeUser({ role: 'SCHOOL_ADMIN', tenantId: schoolA.id, isActive: false }),
  };

  const sessionResolver = makeResolver(users);

  it('returns 401 for unauthenticated /api/v1/auth/me and clean DTO for authenticated user', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });

    const unauthRes = await app.request('/api/v1/auth/me');
    expect(unauthRes.status).toBe(401);

    const authRes = await app.request('/api/v1/auth/me', {
      headers: { 'x-test-session': 'schoolAClassTeacher' },
    });
    expect(authRes.status).toBe(200);
    const body = (await authRes.json()) as {
      success: boolean;
      data: { role: string; effectiveRoles: string[]; permissions: string[]; tenantId?: unknown };
    };
    expect(body.success).toBe(true);
    expect(body.data.role).toBe('CLASS_TEACHER');
    expect(body.data.effectiveRoles).toEqual(['CLASS_TEACHER', 'SUBJECT_TEACHER']);
    expect(body.data.permissions).toContain('attendance:mark');
    expect(body.data.permissions).toContain('marks:enter');
    expect(body.data.permissions).not.toContain('fees:manage');
    // Zero-Leak: internal tenantId not exposed in public profile DTO
    expect(body.data.tenantId).toBeUndefined();

    store.dispose();
  });

  it('enforces cross-tenant isolation, RBAC, Super Admin, and Bias-Free Fee Isolation', async () => {
    const app = new Hono<AppEnv>();
    app.use('*', attachSessionMiddleware(sessionResolver));
    app.onError(globalErrorHandler);

    // Super Admin route
    app.get('/super-admin/tenants', requireSuperAdmin(), (c) => c.json({ ok: true }));

    // Tenant-scoped routes
    const tenantApi = new Hono<AppEnv>();
    tenantApi.use('*', createTenantResolver({ repository: mockTenantRepo, baseDomain: 'schoolerp.local' }));
    tenantApi.use('*', requireTenantSession());

    tenantApi.get('/fees/ledger', requireFeeAccess('admin_only'), (c) => c.json({ ok: true }));
    tenantApi.get('/fees/pay', requireFeeAccess('admin_or_parent'), (c) => c.json({ ok: true }));
    tenantApi.post('/attendance', requirePermission('attendance:mark'), (c) => c.json({ ok: true }));
    tenantApi.post('/marks', requireRoles('SUBJECT_TEACHER'), (c) => c.json({ ok: true }));

    app.route('/t', tenantApi);

    // 1. Super Admin guard
    expect(
      (await app.request('/super-admin/tenants', { headers: { 'x-test-session': 'superAdmin' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/super-admin/tenants', { headers: { 'x-test-session': 'schoolAAdmin' } })).status,
    ).toBe(403);

    // 2. Cross-tenant replay blocked: School A Admin trying to access School B
    expect(
      (
        await app.request('/t/fees/ledger', {
          headers: { 'x-tenant-slug': 'school-b', 'x-test-session': 'schoolAAdmin' },
        })
      ).status,
    ).toBe(403);

    // 3. Inactive user blocked
    expect(
      (
        await app.request('/t/fees/ledger', {
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'inactiveUser' },
        })
      ).status,
    ).toBe(403);

    // 4. Hard Fee Isolation: Teachers & Students ALWAYS get 403 on ALL fee routes
    for (const token of ['schoolAClassTeacher', 'schoolASubjectTeacher', 'schoolAStudent']) {
      expect(
        (
          await app.request('/t/fees/ledger', {
            headers: { 'x-tenant-slug': 'school-a', 'x-test-session': token },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request('/t/fees/pay', {
            headers: { 'x-tenant-slug': 'school-a', 'x-test-session': token },
          })
        ).status,
      ).toBe(403);
    }

    // 5. Parent can access parent fee pay, but NOT admin fee ledger
    expect(
      (
        await app.request('/t/fees/ledger', {
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'schoolAParent' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/t/fees/pay', {
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'schoolAParent' },
        })
      ).status,
    ).toBe(200);

    // 6. School Admin has full fee access
    expect(
      (
        await app.request('/t/fees/ledger', {
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'schoolAAdmin' },
        })
      ).status,
    ).toBe(200);

    // 7. Dual-role Class Teacher + Subject Teacher can mark attendance AND enter marks
    expect(
      (
        await app.request('/t/attendance', {
          method: 'POST',
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'schoolAClassTeacher' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/t/marks', {
          method: 'POST',
          headers: { 'x-tenant-slug': 'school-a', 'x-test-session': 'schoolAClassTeacher' },
        })
      ).status,
    ).toBe(200);
  });
});
