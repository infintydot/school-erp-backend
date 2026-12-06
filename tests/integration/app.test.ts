import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';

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

const emptySessionResolver = {
  async getSession() {
    return null;
  },
};

const activeTenant: TenantContext = {
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'st-marys',
  schemaName: 'tenant_st_marys',
  name: 'St. Marys Matriculation School',
  logoUrl: 'https://cdn.example.com/stmarys.png',
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {
    ai_smart_notes: true,
    bus_tracking: false,
  },
};

const suspendedTenant: TenantContext = {
  ...activeTenant,
  id: '00000000-0000-4000-8000-000000000002',
  slug: 'suspended-school',
  schemaName: 'tenant_suspended_school',
  status: 'suspended',
};

const provisioningTenant: TenantContext = {
  ...activeTenant,
  id: '00000000-0000-4000-8000-000000000003',
  slug: 'new-school',
  schemaName: 'tenant_new_school',
  status: 'provisioning',
};

function createMockRepo(): TenantRepository {
  const bySlug = new Map<string, TenantContext>([
    [activeTenant.slug, activeTenant],
    [suspendedTenant.slug, suspendedTenant],
    [provisioningTenant.slug, provisioningTenant],
  ]);

  return {
    async findBySlug(slug: string) {
      return bySlug.get(slug) ?? null;
    },
    async findByCustomDomain(domain: string) {
      return domain === 'portal.stmarys.edu.in' ? activeTenant : null;
    },
  };
}

describe('Smart School ERP Hono app (Phase 1)', () => {
  it('serves /health/live and /health/ready with security headers', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 4 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const liveRes = await app.request('/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(liveRes.headers.get('X-Frame-Options')).toBe('DENY');
    expect(liveRes.headers.get('X-Request-Id')).toBeTruthy();

    const readyRes = await app.request('/health/ready');
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as { success: boolean; data: { status: string } };
    expect(readyBody.success).toBe(true);
    expect(readyBody.data.status).toBe('ready');

    store.dispose();
  });

  it('returns 503 on /health/ready when database check fails', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: false, latencyMs: 5000 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const readyRes = await app.request('/health/ready');
    expect(readyRes.status).toBe(503);
    store.dispose();
  });

  it('resolves active tenant via X-Tenant-Slug and strips internal fields from DTO', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const res = await app.request('/api/v1/tenant/info', {
      headers: { 'X-Tenant-Slug': 'st-marys' },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: Record<string, unknown>;
    };

    expect(body.success).toBe(true);
    expect(body.data.slug).toBe('st-marys');
    expect(body.data.name).toBe('St. Marys Matriculation School');
    // Zero-Leak assertions: internal schemaName and DB UUID must never be exposed
    expect(body.data.schemaName).toBeUndefined();
    expect(body.data.id).toBeUndefined();

    store.dispose();
  });

  it('resolves tenant via subdomain and custom domain', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const subRes = await app.request('/api/v1/tenant/info', {
      headers: { Host: 'st-marys.schoolerp.local:3000' },
    });
    expect(subRes.status).toBe(200);

    const customRes = await app.request('/api/v1/tenant/info', {
      headers: { Host: 'portal.stmarys.edu.in' },
    });
    expect(customRes.status).toBe(200);

    store.dispose();
  });

  it('blocks suspended and provisioning tenants with appropriate status codes', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const suspendedRes = await app.request('/api/v1/tenant/info', {
      headers: { 'X-Tenant-Slug': 'suspended-school' },
    });
    expect(suspendedRes.status).toBe(403);
    const suspendedBody = (await suspendedRes.json()) as { error: { code: string } };
    expect(suspendedBody.error.code).toBe('TENANT_SUSPENDED');

    const provRes = await app.request('/api/v1/tenant/info', {
      headers: { 'X-Tenant-Slug': 'new-school' },
    });
    expect(provRes.status).toBe(503);
    const provBody = (await provRes.json()) as { error: { code: string } };
    expect(provBody.error.code).toBe('TENANT_PROVISIONING');

    store.dispose();
  });

  it('returns structured 404 for unknown routes', async () => {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const res = await app.request('/does-not-exist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('ROUTE_NOT_FOUND');

    store.dispose();
  });

  it('serves Scalar /docs and /openapi.json in non-production and hides them in production', async () => {
    const store = new InMemoryRateLimitStore();
    const devApp = createApp({
      env: testEnv,
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });

    const specRes = await devApp.request('/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/v1/super-admin/tenants']).toBeDefined();

    const docsRes = await devApp.request('/docs');
    expect(docsRes.status).toBe(200);
    const html = await docsRes.text();
    expect(html.toLowerCase()).toContain('scalar');

    const prodApp = createApp({
      env: { ...testEnv, NODE_ENV: 'production' },
      tenantRepository: createMockRepo(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver: emptySessionResolver,
    });
    expect((await prodApp.request('/docs')).status).toBe(404);
    expect((await prodApp.request('/openapi.json')).status).toBe(404);

    store.dispose();
  });
});
