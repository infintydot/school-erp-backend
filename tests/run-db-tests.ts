import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { appDatabaseUrls, assertNotAppDatabase, TEST_DATABASE_NAME, testDatabaseUrlFor } from './helpers/test-database.js';

/**
 * Runs the database tests in their own empty database, next to the app's database from .env.
 * Creates that database the first time. The app's own data is never read or changed.
 * Usage: npm run test:db [part of a test file name ...]
 */
async function createTestDatabase(appUrl: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const client = new pg.Client({ connectionString: appUrl, connectionTimeoutMillis: 30_000 });
    client.on('error', () => {});
    try {
      await client.connect();
      const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DATABASE_NAME]);
      if (!rowCount) {
        await client.query(`CREATE DATABASE ${TEST_DATABASE_NAME}`);
        console.log(`Created the empty test database "${TEST_DATABASE_NAME}".`);
      }
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      console.log('Could not connect, trying again...');
    } finally {
      await client.end().catch(() => {});
    }
  }
}

async function main(): Promise<void> {
  const [pooledUrl, directUrl] = appDatabaseUrls();
  const appUrl = directUrl ?? pooledUrl;
  if (!appUrl) throw new Error('DATABASE_URL is missing in .env');
  const testUrl = testDatabaseUrlFor(appUrl);
  assertNotAppDatabase(testUrl, appDatabaseUrls());

  // CREATE DATABASE needs a direct connection, so use the direct address with the app's database name.
  const direct = new URL(testUrl);
  direct.pathname = new URL(appUrl).pathname;
  await createTestDatabase(direct.toString());

  const names = process.argv.slice(2);
  console.log(`Running the tests in "${TEST_DATABASE_NAME}". This can take several minutes.`);
  const { status } = spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', ...(names.length ? names : ['db.test'])],
    { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: testUrl } },
  );
  process.exitCode = status ?? 1;
}

main().catch((err: NodeJS.ErrnoException) => {
  console.error(`The tests did not start: ${err.message || err.code || 'no connection to the database'}`);
  process.exitCode = 1;
});
