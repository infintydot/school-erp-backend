import type { MiddlewareHandler } from 'hono';
import { assertValidTenantSchemaName, normalizeTenantSlug } from '../db/tenant/schema-name.js';
import type { TenantContext, TenantRepository } from '../db/tenant/tenant-lookup.js';
import {
  AppError,
  BadRequestError,
  FeatureDisabledError,
  NotFoundError,
  TenantSuspendedError,
} from '../lib/errors.js';
import type { AppEnv } from '../types/hono.js';

export interface TenantResolverOptions {
  repository: TenantRepository;
  baseDomain: string;
}

/**
 * Extracts a tenant slug from a subdomain if Host matches `<slug>.<baseDomain>`.
 */
export function extractSubdomainSlug(hostHeader: string | undefined, baseDomain: string): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(':')[0]?.trim().toLowerCase();
  const base = baseDomain.trim().toLowerCase();
  if (!host || !base || host === base) return null;

  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return null;

  const sub = host.slice(0, -suffix.length);
  // Only allow single-level subdomains (e.g. "stmarys.schoolerp.local")
  if (!sub || sub.includes('.')) return null;
  return sub;
}

/**
 * Resolves the active school tenant for every tenant-scoped route:
 * 1. `X-Tenant-Slug` header (explicit routing for PWA / API clients / local dev)
 * 2. Subdomain of `APP_BASE_DOMAIN` (e.g. `stmarys.schoolerp.com`)
 * 3. Custom domain lookup (e.g. `portal.stmarys.edu.in`)
 *
 * Enforces tenant status (`active` only) and validates schema name before attaching context.
 */
export function createTenantResolver(options: TenantResolverOptions): MiddlewareHandler<AppEnv> {
  const { repository, baseDomain } = options;

  return async (c, next) => {
    const headerSlug = c.req.header('x-tenant-slug');
    const hostHeader = c.req.header('host');

    let tenant: TenantContext | null = null;

    if (headerSlug) {
      const normalized = normalizeTenantSlug(headerSlug);
      tenant = await repository.findBySlug(normalized);
    } else {
      const subSlug = extractSubdomainSlug(hostHeader, baseDomain);
      if (subSlug) {
        const normalized = normalizeTenantSlug(subSlug);
        tenant = await repository.findBySlug(normalized);
      } else if (hostHeader) {
        const hostOnly = hostHeader.split(':')[0]?.trim().toLowerCase();
        if (hostOnly && hostOnly !== 'localhost' && hostOnly !== '127.0.0.1') {
          tenant = await repository.findByCustomDomain(hostOnly);
        }
      }
    }

    if (!tenant) {
      if (!headerSlug && !hostHeader) {
        throw new BadRequestError('Missing tenant identifier');
      }
      throw new NotFoundError('School workspace not found');
    }

    if (tenant.status === 'suspended' || tenant.status === 'archived') {
      throw new TenantSuspendedError();
    }

    if (tenant.status === 'provisioning') {
      throw new AppError({
        message: 'School workspace is still being provisioned. Please try again shortly.',
        statusCode: 503,
        code: 'TENANT_PROVISIONING',
      });
    }

    // Defense-in-depth: always verify schema identifier before downstream handlers use it
    assertValidTenantSchemaName(tenant.schemaName);

    c.set('tenant', tenant);
    await next();
  };
}

/**
 * Route-level feature toggle guard.
 * Blocks access to optional SaaS modules (AI Smart Notes, IVR, WhatsApp, Bus Tracking)
 * when disabled for the resolved school tenant.
 */
export function requireTenantFeature(featureKey: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const tenant = c.get('tenant');
    if (!tenant) {
      throw new NotFoundError('School workspace not resolved');
    }
    if (!tenant.features[featureKey]) {
      throw new FeatureDisabledError(featureKey);
    }
    await next();
  };
}
