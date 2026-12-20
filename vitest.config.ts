import { defineConfig } from 'vitest/config';
import { appDatabaseUrls, assertNotAppDatabase } from './tests/helpers/test-database.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (testDatabaseUrl) assertNotAppDatabase(testDatabaseUrl, appDatabaseUrls());

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // A hosted test database adds network time to every query and drops connections when it is busy,
    // so database runs get longer limits and fewer files at once.
    ...(testDatabaseUrl
      ? {
          testTimeout: 180_000,
          hookTimeout: 300_000,
          minWorkers: 1,
          maxWorkers: 2,
          env: { DB_CONNECTION_TIMEOUT_MS: '30000' },
        }
      : {}),
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
    },
  },
});
