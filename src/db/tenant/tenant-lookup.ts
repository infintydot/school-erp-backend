import { eq, type SQL } from 'drizzle-orm';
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
  /** A promise, so requests that arrive together share one lookup. */
  value: Promise<TenantContext | null>;
  expiresAt: number;
}

/**
 * PostgreSQL-backed TenantRepository with short-lived in-memory caching
 * to avoid hitting `saas_core` on every single API request.
 */
export class PgTenantRepository implements TenantRepository {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs = 60_000) {
    this.ttlMs = ttlMs;
  }

  findBySlug(slug: string): Promise<TenantContext | null> {
    return this.cached(`slug:${slug}`, () => this.load(eq(tenants.slug, slug)));
  }

  findByCustomDomain(domain: string): Promise<TenantContext | null> {
    const normalized = domain.toLowerCase();
    return this.cached(`domain:${normalized}`, () => this.load(eq(tenants.customDomain, normalized)));
  }

  invalidate(slug: string, customDomain?: string | null): void {
    this.cache.delete(`slug:${slug}`);
    if (customDomain) {
      this.cache.delete(`domain:${customDomain.toLowerCase()}`);
    }
  }

  private async load(where: SQL): Promise<TenantContext | null> {
    const db = getSaasDb();
    const rows = await db
      .select({ tenant: tenants, featureKey: tenantFeatureFlags.featureKey, enabled: tenantFeatureFlags.enabled })
      .from(tenants)
      .leftJoin(tenantFeatureFlags, eq(tenantFeatureFlags.tenantId, tenants.id))
      .where(where);
    const tenant = rows[0]?.tenant;
    if (!tenant) return null;

    const features: Record<string, boolean> = {};
    for (const { featureKey, enabled } of rows) {
      if (featureKey !== null) features[featureKey] = enabled ?? false;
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

  private cached(key: string, load: () => Promise<TenantContext | null>): Promise<TenantContext | null> {
    const entry = this.cache.get(key);
    if (entry && Date.now() <= entry.expiresAt) return entry.value;
    const value = load();
    const fresh = { value, expiresAt: Date.now() + this.ttlMs };
    this.cache.set(key, fresh);
    // A failed lookup is tried again by the next request.
    value.catch(() => {
      if (this.cache.get(key) === fresh) this.cache.delete(key);
    });
    return value;
  }
}
