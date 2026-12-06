import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { getRuntimePool } from '../client.js';
import { tenantSchema, type TenantSchema } from '../schemas/tenant.schema.js';
import { quoteIdent } from './schema-name.js';

export type TenantDb = NodePgDatabase<TenantSchema>;

/**
 * Executes a callback inside a PostgreSQL transaction pinned to a single school's
 * isolated schema via `SET LOCAL search_path`.
 *
 * Why transaction-scoped `SET LOCAL`?
 * - Safe with connection pooling (pg.Pool & Neon PgBouncer): search_path automatically
 *   resets on COMMIT/ROLLBACK, eliminating any risk of cross-tenant leakage between requests.
 * - Does not include `public` in search_path so queries cannot accidentally touch
 *   shared or foreign tables.
 */
export async function withTenantDb<T>(
  schemaName: string,
  fn: (db: TenantDb, client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const quotedSchema = quoteIdent(schemaName);
  const client = await getRuntimePool().connect();

  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${quotedSchema}`);

    const txDb = drizzle(client, { schema: tenantSchema });
    const result = await fn(txDb, client);

    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection was already terminated
    }
    throw err;
  } finally {
    client.release();
  }
}
