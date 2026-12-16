import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type {
  OnboardSchoolResult,
  SerializedSubscription,
  SerializedTenant,
  SerializedTenantDetail,
  SuperAdminService,
} from '../../src/modules/super-admin/super-admin.service.js';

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

const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const SUB_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date().toISOString();

function createMockSuperAdminService(): SuperAdminService {
  const tenantState: SerializedTenantDetail = {
    id: TENANT_ID,
    slug: 'sunrise-academy',
    name: 'Sunrise Academy',
    logoUrl: null,
    customDomain: null,
    status: 'active',
    planTier: 'premium',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    createdAt: NOW,
    updatedAt: NOW,
    features: {
      ai_smart_notes: true,
      bus_tracking: true,
    },
    subscription: {
      id: SUB_ID,
      tenantId: TENANT_ID,
      planTier: 'premium',
      billingCycle: 'yearly',
      status: 'active',
      amountMinorUnits: 1200000,
      currency: 'INR',
      currentPeriodStart: NOW,
      currentPeriodEnd: NOW,
      autoSuspendAt: null,
      updatedAt: NOW,
    },
  };

  return {
    async getPlatformOverview() {
      return {
        tenants: { total: 1, active: 1, suspended: 0, provisioning: 0 },
        subscriptions: { pastDue: 0, expiringWithin7Days: 1 },
        security: { unauthorizedAttemptsLast24h: 2 },
      };
    },
    async listTenants(query) {
      return {
        items: [tenantState],
        pagination: { page: query.page, limit: query.limit, total: 1, totalPages: 1 },
      };
    },
    async getTenantById() {
      return tenantState;
    },
    async onboardSchool(input): Promise<OnboardSchoolResult> {
      return {
        tenant: {
          ...tenantState,
          name: input.name,
          slug: input.slug,
          planTier: input.planTier,
        },
        adminAccount: {
          id: 'admin-user-1',
          name: input.adminName,
          email: input.adminEmail,
          role: 'SCHOOL_ADMIN',
          temporaryPassword: input.adminPassword ? undefined : 'Sch@TempPass9',
        },
      };
    },
    async updateTenantStatus(_id, input): Promise<SerializedTenant> {
      tenantState.status = input.status;
      return tenantState;
    },
    async upsertSubscription(_id, input): Promise<SerializedSubscription> {
      const updated: SerializedSubscription = {
        id: SUB_ID,
        tenantId: TENANT_ID,
        planTier: input.planTier,
        billingCycle: input.billingCycle,
        status: input.status,
        amountMinorUnits: input.amountMinorUnits,
        currency: input.currency,
        currentPeriodStart: input.currentPeriodStart.toISOString(),
        currentPeriodEnd: input.currentPeriodEnd.toISOString(),
        autoSuspendAt: input.autoSuspendAt ? input.autoSuspendAt.toISOString() : null,
        updatedAt: NOW,
      };
      tenantState.subscription = updated;
      return updated;
    },
    async listDueSubscriptions() {
      return tenantState.subscription ? [tenantState.subscription] : [];
    },
    async enforceOverdueSuspensions() {
      return { suspendedTenantIds: [TENANT_ID] };
    },
    async getTenantFeatures() {
      return tenantState.features;
    },
    async updateTenantFeatures(_id, input) {
      tenantState.features = { ...tenantState.features, ...input.features };
      return tenantState.features;
    },
    async publishNotice(input, actor) {
      return {
        id: TENANT_ID, createdAt: new Date().toISOString(), metadata: { ...input },
        actorId: actor.actorId, actorRole: actor.actorRole, tenantId: null,
        action: 'platform.notice.published', resource: 'maintenance-notices', statusCode: 201,
        ipAddress: null, requestId: null,
      };
    },
    async listAuditLogs(query) {
      return {
        items: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            tenantId: TENANT_ID,
            actorId: 'super-1',
            actorRole: 'SUPER_ADMIN',
            action: 'TENANT_ONBOARDED',
            resource: `/api/v1/super-admin/tenants/${TENANT_ID}`,
            statusCode: 201,
            ipAddress: '127.0.0.1',
            requestId: 'req-1',
            metadata: { slug: 'sunrise-academy' },
            createdAt: NOW,
          },
        ],
        pagination: { page: query.page, limit: query.limit, total: 1, totalPages: 1 },
      };
    },
  };
}

const sessionResolver: SessionResolver = {
  async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
    const token = headers.get('x-test-session');
    if (token === 'super') {
      return {
        user: {
          id: 'super-1',
          email: 'owner@schoolerp.com',
          name: 'App Owner',
          image: null,
          role: 'SUPER_ADMIN',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('SUPER_ADMIN'),
          tenantId: null,
          isActive: true,
        },
        session: { id: 'sess-super', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'school-admin') {
      return {
        user: {
          id: 'admin-1',
          email: 'admin@school.com',
          name: 'School Admin',
          image: null,
          role: 'SCHOOL_ADMIN',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('SCHOOL_ADMIN'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 'sess-admin', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    return null;
  },
};

const emptyTenantRepo: TenantRepository = {
  async findBySlug() {
    return null;
  },
  async findByCustomDomain() {
    return null;
  },
};

describe('Phase 3: Super Admin (Tier 1 SaaS Control Panel)', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: emptyTenantRepo,
      superAdminService: createMockSuperAdminService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('blocks unauthenticated and non-SuperAdmin users from Tier 1 routes', async () => {
    const { app, cleanup } = buildTestApp();

    expect((await app.request('/api/v1/super-admin/overview')).status).toBe(401);
    expect(
      (
        await app.request('/api/v1/super-admin/overview', {
          headers: { 'x-test-session': 'school-admin' },
        })
      ).status,
    ).toBe(403);

    cleanup();
  });

  it('onboards a school, validates inputs, and returns initial credentials', async () => {
    const { app, cleanup } = buildTestApp();

    // Invalid payload -> 400 VALIDATION_ERROR
    const badRes = await app.request('/api/v1/super-admin/tenants', {
      method: 'POST',
      headers: {
        'x-test-session': 'super',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'X', slug: 'a', adminEmail: 'not-an-email' }),
    });
    expect(badRes.status).toBe(400);

    // Valid onboarding -> 201 Created
    const res = await app.request('/api/v1/super-admin/tenants', {
      method: 'POST',
      headers: {
        'x-test-session': 'super',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Sunrise Academy',
        slug: 'sunrise-academy',
        planTier: 'premium',
        adminName: 'Principal Rao',
        adminEmail: 'principal@sunrise.edu.in',
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      success: boolean;
      data: {
        tenant: Record<string, unknown>;
        adminAccount: { email: string; role: string; temporaryPassword?: string };
      };
    };
    expect(body.success).toBe(true);
    expect(body.data.tenant.slug).toBe('sunrise-academy');
    expect(body.data.tenant.schemaName).toBeUndefined(); // Zero-Leak DTO
    expect(body.data.adminAccount.role).toBe('SCHOOL_ADMIN');
    expect(body.data.adminAccount.temporaryPassword).toBeTruthy();

    cleanup();
  });

  it('supports tenant suspension, feature toggles, subscription updates, and audit logs', async () => {
    const { app, cleanup } = buildTestApp();
    const superHeaders = {
      'x-test-session': 'super',
      'content-type': 'application/json',
    };

    const notice = { title: 'Test maintenance', message: 'Test message', severity: 'info' };
    const post = (headers: Record<string, string>) => app.request('/api/v1/super-admin/maintenance-notices', {
      method: 'POST', headers, body: JSON.stringify(notice),
    });
    expect((await post({})).status).toBe(401);
    const posted = await post(superHeaders);
    expect(posted.status).toBe(201);
    expect(await posted.json()).toMatchObject({ data: notice });

    // Suspend school
    const suspendRes = await app.request(`/api/v1/super-admin/tenants/${TENANT_ID}/status`, {
      method: 'PATCH',
      headers: superHeaders,
      body: JSON.stringify({ status: 'suspended', reason: 'Invoice overdue' }),
    });
    expect(suspendRes.status).toBe(200);
    const suspendBody = (await suspendRes.json()) as { data: { status: string } };
    expect(suspendBody.data.status).toBe('suspended');

    // Toggle features
    const featureRes = await app.request(`/api/v1/super-admin/tenants/${TENANT_ID}/features`, {
      method: 'PUT',
      headers: superHeaders,
      body: JSON.stringify({
        features: { ai_smart_notes: true, bus_tracking: false },
      }),
    });
    expect(featureRes.status).toBe(200);
    const featureBody = (await featureRes.json()) as { data: { features: Record<string, boolean> } };
    expect(featureBody.data.features.bus_tracking).toBe(false);

    // Reject unknown feature key
    const badFeatureRes = await app.request(`/api/v1/super-admin/tenants/${TENANT_ID}/features`, {
      method: 'PUT',
      headers: superHeaders,
      body: JSON.stringify({ features: { unknown_module: true } }),
    });
    expect(badFeatureRes.status).toBe(400);

    // Enforce overdue suspensions
    const enforceRes = await app.request('/api/v1/super-admin/subscriptions/enforce-overdue', {
      method: 'POST',
      headers: superHeaders,
    });
    expect(enforceRes.status).toBe(200);

    // Audit logs & Overview
    const auditRes = await app.request('/api/v1/super-admin/audit-logs?minStatusCode=200', {
      headers: { 'x-test-session': 'super' },
    });
    expect(auditRes.status).toBe(200);

    const overviewRes = await app.request('/api/v1/super-admin/overview', {
      headers: { 'x-test-session': 'super' },
    });
    expect(overviewRes.status).toBe(200);

    cleanup();
  });
});
