import 'dotenv/config';
import { closeDbPools, getDirectPool } from '../db/client.js';
import { logger } from '../lib/logger.js';

/**
 * Finds schemas that interrupted database tests left behind in the database from .env.
 * Lists them by default; deletes them only with --delete. Schemas that belong to a school are never touched.
 * Usage: npm run db:drop-test-schemas [-- --delete]
 */
const TEST_SCHEMA = '^tenant_(aitest|autofilltest|classtest|goalstest|hwtest|markstest|rolestest|timetabletest)_[0-9]{13}$';

async function main(): Promise<void> {
  const pool = getDirectPool();
  const { rows } = await pool.query<{ name: string }>(
    `SELECT nspname AS name FROM pg_namespace
     WHERE nspname ~ $1 AND nspname NOT IN (SELECT schema_name FROM saas_core.tenants)
     ORDER BY nspname`,
    [TEST_SCHEMA],
  );
  const schemas = rows.map((row) => row.name);
  if (!process.argv.includes('--delete')) {
    logger.info({ schemas }, schemas.length ? 'Leftover test schemas (nothing deleted)' : 'No leftover test schemas');
    return;
  }
  for (const schema of schemas) {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    logger.info({ schema }, 'Deleted leftover test schema');
  }
  logger.info({ deleted: schemas.length }, 'Finished');
}

main()
  .catch((err) => {
    logger.error({ err }, 'Could not clean up test schemas');
    process.exitCode = 1;
  })
  .finally(closeDbPools);
