import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types/hono.js';

/**
 * Enterprise HTTP security headers (Layer 0).
 * Complements HttpOnly cookies and strict CORS.
 */
export function securityHeadersMiddleware(isProduction: boolean): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();

    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    c.header('X-DNS-Prefetch-Control', 'off');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Resource-Policy', 'same-site');

    if (isProduction) {
      c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    }
  };
}
