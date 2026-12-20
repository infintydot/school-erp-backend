import 'dotenv/config';
import { inArray } from 'drizzle-orm';
import { closeDbPools, getSaasDb } from '../db/client.js';
import { tenants } from '../db/schemas/saas.schema.js';
import { runTenantMigrations } from '../db/tenant/provisioner.js';
import { logger } from '../lib/logger.js';
import { waitForSlowDatabase, withRetry } from './script-database.js';

/**
 * Applies all pending versioned tenant migrations across every active/provisioning school schema.
 * Usage: npm run db:migrate-tenants
 */
async function main(): Promise<void> {
  waitForSlowDatabase();
  const rows = await withRetry('list schools', () =>
    getSaasDb()
      .select({
        slug: tenants.slug,
        schemaName: tenants.schemaName,
        status: tenants.status,
      })
      .from(tenants)
      .where(inArray(tenants.status, ['active', 'provisioning', 'suspended'])),
  );

  logger.info({ tenantCount: rows.length }, 'Running tenant schema migrations');

  for (const row of rows) {
    const result = await withRetry(row.slug, () => runTenantMigrations(row.schemaName));
    logger.info(
      { slug: row.slug, schemaName: row.schemaName, appliedVersions: result.appliedVersions },
      'Tenant schema up to date',
    );
  }

  await closeDbPools();
}

main().catch(async (err) => {
  logger.error({ err }, 'Tenant schema migration run failed');
  await closeDbPools();
  process.exit(1);
});
