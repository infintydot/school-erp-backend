import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { getEnv } from '../config/env.js';
import { logger } from '../lib/logger.js';
import * as saasSchema from './schemas/saas.schema.js';

const { Pool } = pg;

export type SaasDb = NodePgDatabase<typeof saasSchema>;

let runtimePool: pg.Pool | null = null;
let directPool: pg.Pool | null = null;
let saasDbInstance: SaasDb | null = null;

function createPool(connectionString: string, max: number, min: number): pg.Pool {
  const env = getEnv();
  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    min: Math.min(min, max),
    // Queries started together travel together, instead of each waiting for the one before.
    pipeline: true,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? undefined
      : { rejectUnauthorized: true },
  });

  pool.on('error', (err) => {
    const pgError = err as NodeJS.ErrnoException;
    logger.warn(
      {
        error: {
          name: err.name,
          ...(pgError.code ? { code: pgError.code } : {}),
          ...(pgError.syscall ? { syscall: pgError.syscall } : {}),
        },
      },
      'Idle PostgreSQL client disconnected',
    );
  });

  return pool;
}

/**
 * Runtime connection pool (uses Neon pooled URL when configured).
 */
export function getRuntimePool(): pg.Pool {
  if (!runtimePool) {
    const env = getEnv();
    runtimePool = createPool(env.DATABASE_URL, env.DB_POOL_MAX, env.DB_POOL_MIN);
  }
  return runtimePool;
}

/**
 * Direct non-pooled connection pool for DDL operations (tenant schema creation & migrations).
 */
export function getDirectPool(): pg.Pool {
  if (!directPool) {
    const env = getEnv();
    const directUrl = env.DIRECT_DATABASE_URL ?? env.DATABASE_URL;
    directPool = createPool(directUrl, Math.min(env.DB_POOL_MAX, 5), 0);
  }
  return directPool;
}

/**
 * Drizzle ORM instance bound to the `saas_core` control-plane schema.
 */
export function getSaasDb(): SaasDb {
  if (!saasDbInstance) {
    saasDbInstance = drizzle(getRuntimePool(), { schema: saasSchema });
  }
  return saasDbInstance;
}

/**
 * Lightweight DB readiness probe (`SELECT 1`).
 */
export async function checkDbHealth(): Promise<{ ok: boolean; latencyMs: number }> {
  const start = performance.now();
  try {
    await getRuntimePool().query('SELECT 1');
    return { ok: true, latencyMs: Math.round(performance.now() - start) };
  } catch (err) {
    logger.error({ err }, 'Database health check failed');
    return { ok: false, latencyMs: Math.round(performance.now() - start) };
  }
}

/** Opens the connections that stay ready, so the first visitors do not wait for them. */
export async function warmUpDb(): Promise<void> {
  const { DB_POOL_MAX, DB_POOL_MIN } = getEnv();
  const clients = await Promise.allSettled(
    Array.from({ length: Math.min(DB_POOL_MIN, DB_POOL_MAX) }, () => getRuntimePool().connect()),
  );
  for (const client of clients) if (client.status === 'fulfilled') client.value.release();
}

/**
 * Gracefully drains all PostgreSQL connection pools on process shutdown.
 */
export async function closeDbPools(): Promise<void> {
  const closers: Promise<void>[] = [];
  if (runtimePool) {
    closers.push(runtimePool.end());
    runtimePool = null;
  }
  if (directPool) {
    closers.push(directPool.end());
    directPool = null;
  }
  saasDbInstance = null;
  await Promise.allSettled(closers);
}
