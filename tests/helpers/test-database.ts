import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import pg from 'pg';

/** Host, port and database name. Neon's pooled and direct addresses reach the same database, so they count as one. */
export function databaseIdentity(url: string): string {
  const { hostname, port, pathname } = new URL(url);
  return `${hostname.toLowerCase().replace(/^([^.]+)-pooler\./, '$1.')}:${port || '5432'}${pathname}`;
}

/** Stops the run when the tests point at the app's own database. The message never includes an address. */
export function assertNotAppDatabase(testUrl: string, appUrls: (string | undefined)[]): void {
  const test = databaseIdentity(testUrl);
  if (appUrls.some((url) => url && databaseIdentity(url) === test)) {
    throw new Error(
      'TEST_DATABASE_URL is the same database as the app (DATABASE_URL in .env). ' +
        'Run `npm run test:db` instead: it uses a separate test database by itself. No tests were run.',
    );
  }
}

/** The app's addresses come from the .env file, because tests replace DATABASE_URL in the environment. */
export function appDatabaseUrls(envFile = '.env'): (string | undefined)[] {
  const file = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
  return [file.DATABASE_URL, file.DIRECT_DATABASE_URL, process.env.DATABASE_URL, process.env.DIRECT_DATABASE_URL];
}

export const TEST_DATABASE_NAME = 'erp_test';

/** The address of the separate test database on the same server as the app, always the direct one. */
export function testDatabaseUrlFor(appUrl: string): string {
  const url = new URL(appUrl);
  url.hostname = url.hostname.replace(/^([^.]+)-pooler\./, '$1.');
  url.pathname = `/${TEST_DATABASE_NAME}`;
  return url.toString();
}

/** One connection that opens again by itself if a hosted database drops it between queries. */
export function openTestDatabase(url: string, schema: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 30_000,
    keepAlive: true,
  });
  pool.on('error', () => {});
  pool.on('connect', (client) => {
    client.query(`SET search_path TO ${schema}`).catch(() => {});
  });
  return pool;
}

/**
 * Login accounts live outside the school's schema. The empty test database does not have them, so this adds
 * the columns the role rules use. Does nothing where the table already exists.
 */
export async function ensureAuthUsers(db: pg.Pool): Promise<void> {
  // Test files run at the same time, so one sends all of it at once and the others wait.
  await db.query(`
    BEGIN;
    SELECT pg_advisory_xact_lock(72617);
    CREATE SCHEMA IF NOT EXISTS saas_core;
    CREATE TABLE IF NOT EXISTS saas_core.auth_users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', role TEXT NOT NULL,
      secondary_roles TEXT[] NOT NULL DEFAULT '{}', department_permissions TEXT[] NOT NULL DEFAULT '{}',
      tenant_id UUID, is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    COMMIT;`);
}

/** Drops a test schema on a fresh connection, so a lost connection does not leave the schema behind. */
export async function dropTestSchema(url: string, schema: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      return;
    } catch (err) {
      if (attempt === 3) throw err;
    } finally {
      await client.end().catch(() => {});
    }
  }
}
