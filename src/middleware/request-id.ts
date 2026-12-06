import crypto from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { logger } from '../lib/logger.js';
import type { AppEnv } from '../types/hono.js';

const REQUEST_ID_HEADER = 'x-request-id';

export function requestContextMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incomingId = c.req.header(REQUEST_ID_HEADER)?.trim();
    const requestId =
      incomingId && incomingId.length <= 128 ? incomingId : crypto.randomUUID();

    c.set('requestId', requestId);
    c.header('X-Request-Id', requestId);

    const start = performance.now();
    await next();
    const durationMs = Math.round(performance.now() - start);

    const status = c.res.status;
    const logPayload = {
      requestId,
      method: c.req.method,
      path: c.req.path,
      status,
      durationMs,
      tenantSlug: c.get('tenant')?.slug,
    };

    if (status >= 500) {
      logger.error(logPayload, 'HTTP request failed');
    } else if (status >= 400) {
      logger.warn(logPayload, 'HTTP client error');
    } else {
      logger.info(logPayload, 'HTTP request completed');
    }
  };
}
