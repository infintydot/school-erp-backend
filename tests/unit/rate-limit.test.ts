import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { globalErrorHandler } from '../../src/middleware/error-handler.js';
import { createRateLimiter, InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { AppEnv } from '../../src/types/hono.js';

describe('rate limiter middleware', () => {
  it('allows requests within quota and returns 429 with Retry-After once exceeded', async () => {
    const store = new InMemoryRateLimitStore();
    const app = new Hono<AppEnv>();

    app.use(
      '*',
      createRateLimiter({
        windowMs: 60_000,
        maxRequests: 2,
        keyPrefix: 'test',
        store,
      }),
    );
    app.get('/ping', (c) => c.json({ ok: true }));
    app.onError(globalErrorHandler);

    const headers = { 'x-forwarded-for': '203.0.113.10' };

    const res1 = await app.request('/ping', { headers });
    expect(res1.status).toBe(200);
    expect(res1.headers.get('RateLimit-Remaining')).toBe('1');

    const res2 = await app.request('/ping', { headers });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('RateLimit-Remaining')).toBe('0');

    const res3 = await app.request('/ping', { headers });
    expect(res3.status).toBe(429);
    expect(res3.headers.get('Retry-After')).toBeTruthy();

    const body = (await res3.json()) as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('TOO_MANY_REQUESTS');

    store.dispose();
  });
});
