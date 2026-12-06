import { Hono } from 'hono';
import { okResponse } from '../lib/dto.js';
import type { AppEnv } from '../types/hono.js';

export interface HealthRoutesDeps {
  checkDbHealth: () => Promise<{ ok: boolean; latencyMs: number }>;
}

export function createHealthRoutes(deps: HealthRoutesDeps): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * Liveness probe — confirms the Node.js process is up.
   */
  routes.get('/live', (c) => {
    return c.json(
      okResponse({
        status: 'alive',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      }),
      200,
    );
  });

  /**
   * Readiness probe — confirms Neon PostgreSQL connectivity.
   */
  routes.get('/ready', async (c) => {
    const db = await deps.checkDbHealth();
    if (!db.ok) {
      return c.json(
        {
          success: false,
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Database connectivity check failed',
            requestId: c.get('requestId'),
          },
        },
        503,
      );
    }

    return c.json(
      okResponse({
        status: 'ready',
        database: { ok: true, latencyMs: db.latencyMs },
        timestamp: new Date().toISOString(),
      }),
      200,
    );
  });

  return routes;
}
