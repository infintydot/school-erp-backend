import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The Postgres versions of the AI usage store and the per-school settings store.
 * Skipped unless TEST_DATABASE_URL is set. Recreates the `saas_core` schema, so it only runs on a local database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(TEST_DATABASE_URL ?? '');
const MODEL = 'gemini-2.5-flash';

describe.skipIf(!isLocal)('AI usage store on PostgreSQL', () => {
  let sql: pg.Client;
  let closePools: () => Promise<void>;
  let store: import('../../src/modules/ai-usage/ai-usage.store.js').PgAiUsageStore;
  let settings: import('../../src/modules/ai-doubts/school-ai-settings.store.js').PgSchoolAiSettingsStore;
  let school: string;
  let otherSchool: string;

  const plan = (contractStart: string, contractEnd: string) => ({
    packageName: null,
    creditAllowance: 100,
    contractStart,
    contractEnd,
    priceAmountInr: 50000,
    taxPercent: 18,
    priceIncludesTax: true,
    status: 'active' as const,
  });
  const use = (tenantId: string, usageDate: string, credits: number, costInr: number) =>
    store.addDailyUsage({
      tenantId, usageDate, feature: 'chat', model: MODEL, inputTokens: 10, outputTokens: 5, credits, costInr,
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';
    sql = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await sql.connect();
    await sql.query('DROP SCHEMA IF EXISTS saas_core CASCADE');
    for (const file of readdirSync('drizzle/saas').filter((name) => name.endsWith('.sql')).sort()) {
      for (const statement of readFileSync(`drizzle/saas/${file}`, 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) await sql.query(statement);
      }
    }
    const addSchool = async (slug: string) =>
      (
        await sql.query<{ id: string }>(
          `INSERT INTO saas_core.tenants (slug, schema_name, name, status, plan_tier)
           VALUES ($1, 'tenant_' || $1, $1, 'active', 'premium') RETURNING id`,
          [slug],
        )
      ).rows[0]!.id;
    school = await addSchool('alpha');
    otherSchool = await addSchool('beta');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    store = new (await import('../../src/modules/ai-usage/ai-usage.store.js')).PgAiUsageStore();
    settings = new (
      await import('../../src/modules/ai-doubts/school-ai-settings.store.js')
    ).PgSchoolAiSettingsStore();
  }, 60_000);

  afterAll(async () => {
    await sql?.query('DROP SCHEMA IF EXISTS saas_core CASCADE');
    await sql?.end();
    await closePools?.();
  });

  it('reserves credits up to the allowance and not past it, also with calls at the same time', async () => {
    await store.savePlan(school, plan('2026-01-01', '2026-12-31'), 'owner');
    const results = await Promise.all(Array.from({ length: 8 }, () => store.reserveCredits(school, 30, '2026-06-01')));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, reason: 'exhausted' });
    expect((await store.getPlan(school))!.creditsUsed).toBe(90);
  });

  it('keeps the counter when the same contract is edited, and starts again for a new contract', async () => {
    await use(school, '2026-06-01', 90, 4.5);
    await use(school, '2027-01-02', 7, 0.25);
    const edited = await store.savePlan(school, { ...plan('2026-01-01', '2026-12-31'), creditAllowance: 500 }, 'owner');
    expect(edited).toMatchObject({ creditAllowance: 500, creditsUsed: 90 });
    const renewed = await store.savePlan(school, plan('2027-01-01', '2027-12-31'), 'owner');
    expect(renewed.creditsUsed).toBe(7);
  });

  it('starts with packages up to 3,000 users, and a plan keeps its numbers when its package changes', async () => {
    const starter = await store.listPackages();
    expect(starter.map((p) => [p.name, p.maxUsers])).toEqual([
      ['Starter', 200], ['Small', 500], ['Medium', 1500], ['Large', 3000],
    ]);
    const small = starter[1]!;
    const { creditAllowance, priceAmountInr, taxPercent, priceIncludesTax } = small;
    const bought = { packageName: small.name, creditAllowance, priceAmountInr, taxPercent, priceIncludesTax };
    await store.savePlan(otherSchool, { ...plan('2026-01-01', '2026-12-31'), ...bought }, 'owner');
    const { id, ...values } = small;
    await store.savePackage(id, { ...values, creditAllowance: 5 }, 'owner');
    expect((await store.listPackages())[0]).toMatchObject({ name: 'Small', creditAllowance: 5 });
    await store.deletePackage(id);
    expect(await store.getPlan(otherSchool)).toMatchObject(bought);
    await expect(store.deletePackage(id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(store.savePackage(id, values, 'owner')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('adds usage up per school and day, and since each school’s contract started', async () => {
    await use(otherSchool, '2026-06-01', 5, 0.5);
    await use(otherSchool, '2026-06-01', 5, 0.5);
    const days = await store.dailyUsageAllSchools('2026-05-31', '2026-06-01');
    expect(days).toHaveLength(2);
    expect(days.find((d) => d.tenantId === otherSchool)).toEqual({
      tenantId: otherSchool, usageDate: '2026-06-01', requests: 2, credits: 10, costInr: 1,
    });
    const contract = await store.contractUsageAllSchools();
    expect(contract.get(school)).toEqual({ requests: 1, credits: 7, costInr: 0.25 });
    expect(contract.get(otherSchool)).toEqual({ requests: 2, credits: 10, costInr: 1 });
  });

  it('saves only the changed school setting, and removes the settings with the school', async () => {
    expect(await settings.get(school)).toBeNull();
    await settings.save(school, { apiKeyEncrypted: 'sealed', apiKeyHint: 'aaaa' }, 'owner');
    expect(await settings.get(school)).toMatchObject({ enabled: true, apiKeyEncrypted: 'sealed' });
    await settings.save(school, { enabled: false }, 'owner');
    expect(await settings.get(school)).toMatchObject({ enabled: false, apiKeyEncrypted: 'sealed', apiKeyHint: 'aaaa' });
    expect(await settings.schoolExists(school)).toBe(true);
    await sql.query('DELETE FROM saas_core.tenants WHERE id = $1', [school]);
    expect(await settings.schoolExists(school)).toBe(false);
    expect(await settings.list()).toEqual([]);
  });
});
