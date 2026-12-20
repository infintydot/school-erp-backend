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
 *
 * Every trip to a distant database costs time, so this avoids the ones nobody needs to wait for:
 * BEGIN travels together with the first query, and when the callback only ran SELECTs there is nothing
 * to save, so the COMMIT finishes after the result is returned.
 */
export async function withTenantDb<T>(
  schemaName: string,
  fn: (db: TenantDb, client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const quotedSchema = quoteIdent(schemaName);
  const client = await getRuntimePool().connect();
  // When one of several queries fails, code that is still running must not go on with this connection:
  // after the rollback it may already serve another school.
  let finished = false;
  const guarded = new Proxy(client, {
    get(target, property) {
      if (property === 'query' && finished) {
        return () => Promise.reject(new Error('This transaction has already finished'));
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  // Code that takes the raw client can run anything, so treat it as writing.
  let onlySelects = fn.length < 2;

  try {
    // One message, so the transaction never starts without its search_path. If it fails, so does all that follows.
    const begin = client.query(`BEGIN; SET LOCAL search_path TO ${quotedSchema}`);
    begin.catch(() => {});

    const txDb = drizzle(guarded, {
      schema: tenantSchema,
      logger: {
        logQuery(query) {
          if (!/^\s*\(*\s*select\b/i.test(query)) onlySelects = false;
        },
      },
    });
    const result = await fn(txDb, guarded);
    await begin;
    finished = true;

    const commit = client.query('COMMIT');
    if (onlySelects) {
      commit.then(
        () => client.release(),
        (err: Error) => client.release(err),
      );
      return result;
    }
    await commit;
    client.release();
    return result;
  } catch (err) {
    finished = true;
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (rollbackError) {
      // The connection is broken: close it instead of giving it to the next request.
      client.release(rollbackError as Error);
    }
    throw err;
  }
}
