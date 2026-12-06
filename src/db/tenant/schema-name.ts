import { BadRequestError } from '../../lib/errors.js';

const TENANT_SLUG_REGEX = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const TENANT_SCHEMA_REGEX = /^tenant_[a-z][a-z0-9_]{1,48}$/;

const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'billing',
  'cdn',
  'default',
  'docs',
  'health',
  'information_schema',
  'internal',
  'mail',
  'metrics',
  'pg_catalog',
  'pg_toast',
  'platform',
  'public',
  'root',
  'saas',
  'saas_core',
  'static',
  'status',
  'superadmin',
  'support',
  'system',
  'www',
]);

/**
 * Normalizes and strictly validates a school tenant slug.
 * Prevents reserved namespace collisions and invalid URL/subdomain labels.
 */
export function normalizeTenantSlug(rawSlug: string): string {
  const normalized = rawSlug.trim().toLowerCase();

  if (!TENANT_SLUG_REGEX.test(normalized)) {
    throw new BadRequestError(
      'Tenant slug must be 3-40 characters, start with a letter, and contain only lowercase letters, numbers, and hyphens',
    );
  }

  if (normalized.includes('--')) {
    throw new BadRequestError('Tenant slug cannot contain consecutive hyphens');
  }

  if (RESERVED_SLUGS.has(normalized)) {
    throw new BadRequestError(`Tenant slug '${normalized}' is reserved`);
  }

  return normalized;
}

/**
 * Deterministically maps a validated tenant slug to an isolated PostgreSQL schema name.
 * Example: "st-marys-chennai" -> "tenant_st_marys_chennai"
 */
export function toTenantSchemaName(rawSlug: string): string {
  const slug = normalizeTenantSlug(rawSlug);
  const schemaName = `tenant_${slug.replace(/-/g, '_')}`;
  assertValidTenantSchemaName(schemaName);
  return schemaName;
}

/**
 * Guard called before any SQL identifier interpolation (e.g. CREATE SCHEMA / SET LOCAL search_path).
 * Guarantees zero SQL injection risk.
 */
export function assertValidTenantSchemaName(schemaName: string): asserts schemaName is string {
  if (!TENANT_SCHEMA_REGEX.test(schemaName)) {
    throw new BadRequestError('Invalid tenant schema identifier');
  }
}

/**
 * Safely quotes a validated PostgreSQL identifier.
 */
export function quoteIdent(identifier: string): string {
  assertValidTenantSchemaName(identifier);
  return `"${identifier}"`;
}
