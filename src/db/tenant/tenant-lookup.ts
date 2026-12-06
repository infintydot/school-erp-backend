import { eq } from 'drizzle-orm';
import { getSaasDb } from '../client.js';
import { tenantFeatureFlags, tenants, type TenantRow } from '../schemas/saas.schema.js';

export interface TenantContext {
  id: string;
  slug: string;
  schemaName: string;
  name: string;
  logoUrl: string | null;
  status: TenantRow['status'];
  planTier: TenantRow['planTier'];
  timezone: string;
  locale: string;
  features: Record<string, boolean>;
}

export interface TenantRepository {
  findBySlug(slug: string): Promise<TenantContext | null>;
  findByCustomDomain(domain: string): Promise<TenantContext | null>;
}

interface CacheEntry {
  value: TenantContext | null;
  expiresAt: number;
}

/**
 * PostgreSQL-backed TenantRepository with short-lived in-memory caching
 * to avoid hitting `saas_core` on every single API request.
 */
export class PgTenantRepository implements TenantRepository {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs = 30_000) {
    this.ttlMs = ttlMs;
  }

  async findBySlug(slug: string): Promise<TenantContext | null> {
    const cacheKey = `slug:${slug}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    const db = getSaasDb();
    const rows = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);

    const tenant = rows[0];
    if (!tenant) {
      this.setCached(cacheKey, null);
      return null;
    }

    const context = await this.hydrateContext(tenant);
    this.setCached(cacheKey, context);
    return context;
  }

  async findByCustomDomain(domain: string): Promise<TenantContext | null> {
    const normalized = domain.toLowerCase();
    const cacheKey = `domain:${normalized}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    const db = getSaasDb();
    const rows = await db
      .select()
      .from(tenants)
      .where(eq(tenants.customDomain, normalized))
      .limit(1);

    const tenant = rows[0];
    if (!tenant) {
      this.setCached(cacheKey, null);
      return null;
    }

    const context = await this.hydrateContext(tenant);
    this.setCached(cacheKey, context);
    return context;
  }

  invalidate(slug: string, customDomain?: string | null): void {
    this.cache.delete(`slug:${slug}`);
    if (customDomain) {
      this.cache.delete(`domain:${customDomain.toLowerCase()}`);
    }
  }

  private async hydrateContext(tenant: TenantRow): Promise<TenantContext> {
    const db = getSaasDb();
    const flagRows = await db
      .select({
        featureKey: tenantFeatureFlags.featureKey,
        enabled: tenantFeatureFlags.enabled,
      })
      .from(tenantFeatureFlags)
      .where(eq(tenantFeatureFlags.tenantId, tenant.id));

    const features: Record<string, boolean> = {};
    for (const row of flagRows) {
      features[row.featureKey] = row.enabled;
    }

    return {
      id: tenant.id,
      slug: tenant.slug,
      schemaName: tenant.schemaName,
      name: tenant.name,
      logoUrl: tenant.logoUrl,
      status: tenant.status,
      planTier: tenant.planTier,
      timezone: tenant.timezone,
      locale: tenant.locale,
      features,
    };
  }

  private getCached(key: string): TenantContext | null | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value;
  }

  private setCached(key: string, value: TenantContext | null): void {
    this.cache.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}
