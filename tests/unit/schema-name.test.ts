import { describe, expect, it } from 'vitest';
import {
  assertValidTenantSchemaName,
  normalizeTenantSlug,
  quoteIdent,
  toTenantSchemaName,
} from '../../src/db/tenant/schema-name.js';

describe('tenant schema-name validation', () => {
  it('normalizes valid slugs and maps them to deterministic tenant schema names', () => {
    expect(normalizeTenantSlug('  St-Marys-Chennai  ')).toBe('st-marys-chennai');
    expect(toTenantSchemaName('st-marys-chennai')).toBe('tenant_st_marys_chennai');
    expect(quoteIdent('tenant_st_marys_chennai')).toBe('"tenant_st_marys_chennai"');
  });

  it('rejects reserved namespaces', () => {
    expect(() => normalizeTenantSlug('public')).toThrow(/reserved/i);
    expect(() => normalizeTenantSlug('saas_core')).toThrow();
    expect(() => normalizeTenantSlug('admin')).toThrow(/reserved/i);
    expect(() => normalizeTenantSlug('api')).toThrow(/reserved/i);
  });

  it('rejects SQL injection attempts and malformed identifiers', () => {
    expect(() => normalizeTenantSlug('school"; DROP TABLE users;--')).toThrow();
    expect(() => normalizeTenantSlug('ab')).toThrow(); // too short
    expect(() => normalizeTenantSlug('123school')).toThrow(); // must start with letter
    expect(() => normalizeTenantSlug('school--one')).toThrow(/consecutive hyphens/i);
    expect(() => assertValidTenantSchemaName('public')).toThrow();
    expect(() => assertValidTenantSchemaName('tenant_a; DROP SCHEMA public')).toThrow();
  });
});
