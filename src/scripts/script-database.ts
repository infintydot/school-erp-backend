import { getDirectPool, getRuntimePool } from '../db/client.js';
import { logger } from '../lib/logger.js';

const ATTEMPTS = 5;
const CONNECT_TIMEOUT_MS = 30_000;

/** True when the database could not be reached or the connection dropped, not when a query was wrong. */
function isConnectionError(err: unknown): boolean {
  for (let cause = err; cause instanceof Error; cause = cause.cause) {
    const code = (cause as NodeJS.ErrnoException).code ?? '';
    if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|ENETUNREACH|08\w{3}|57P0[123])$/.test(code)) return true;
    if (/connection terminated|timeout exceeded when trying to connect/i.test(cause.message)) return true;
  }
  return false;
}

/** Only for steps that are safe to repeat, such as one transaction that skips what is already done. */
export async function withRetry<T>(step: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (attempt === ATTEMPTS || !isConnectionError(err)) throw err;
      logger.warn({ step, attempt, of: ATTEMPTS }, 'Lost the database connection, trying again');
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

/** Call before the first query. Scripts can afford to wait for a slow database; the app fails fast instead. */
export function waitForSlowDatabase(): void {
  const configured = Number(process.env.DB_CONNECTION_TIMEOUT_MS) || 0;
  process.env.DB_CONNECTION_TIMEOUT_MS = String(Math.max(configured, CONNECT_TIMEOUT_MS));
  // Without a listener, a connection that drops mid-update would crash the script instead of being retried.
  for (const pool of [getDirectPool(), getRuntimePool()]) {
    pool.on('connect', (client) => client.on('error', () => {}));
  }
}
