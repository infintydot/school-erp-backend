import 'dotenv/config';
import { inArray } from 'drizzle-orm';
import { closeDbPools, getSaasDb } from '../db/client.js';
import { staffProfiles } from '../db/schemas/tenant.schema.js';
import { tenants } from '../db/schemas/saas.schema.js';
import { withTenantDb } from '../db/tenant/tenant-db.js';
import { logger } from '../lib/logger.js';
import { syncTeacherRoles } from '../modules/school-master/staff-roles.js';
import { waitForSlowDatabase, withRetry } from './script-database.js';

/**
 * Brings existing staff up to date: whoever is mapped to a subject or class gets the matching teacher role.
 * Only adds roles, never removes one. Safe to run again.
 * Usage: npm run db:sync-teacher-roles
 */
async function main(): Promise<void> {
  waitForSlowDatabase();
  const schools = await withRetry('list schools', () =>
    getSaasDb()
      .select({ id: tenants.id, slug: tenants.slug, schemaName: tenants.schemaName })
      .from(tenants)
      .where(inArray(tenants.status, ['active', 'provisioning', 'suspended'])),
  );
  for (const school of schools) {
    const changed = await withRetry(school.slug, () =>
      withTenantDb(school.schemaName, async (db) => {
        const staff = await db.select({ id: staffProfiles.id }).from(staffProfiles);
        return syncTeacherRoles(db, school.id, staff.map((s) => s.id), true);
      }),
    );
    logger.info({ slug: school.slug, staffUpdated: changed.length }, 'Teacher roles up to date');
  }
  await closeDbPools();
}

main().catch(async (err) => {
  logger.error({ err }, 'Could not update teacher roles');
  await closeDbPools();
  process.exit(1);
});
