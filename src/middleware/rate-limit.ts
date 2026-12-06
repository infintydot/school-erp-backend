import type { Context, MiddlewareHandler } from 'hono';
import { TooManyRequestsError } from '../lib/errors.js';
import type { AppEnv } from '../types/hono.js';

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

export interface RateLimitStore {
  consume(key: string, windowMs: number, maxRequests: number): Promise<RateLimitDecision> | RateLimitDecision;
}

/**
 * Fixed-window in-memory rate limit store with automatic expired-bucket cleanup.
 * Swap with a Redis-backed RateLimitStore when scaling horizontally across multiple nodes.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly cleanupInterval: NodeJS.Timeout;

  constructor(cleanupIntervalMs = 60_000) {
    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      for (const [key, bucket] of this.buckets.entries()) {
        if (now >= bucket.resetAtMs) {
          this.buckets.delete(key);
        }
      }
    }, cleanupIntervalMs);
    this.cleanupInterval.unref();
  }

  consume(key: string, windowMs: number, maxRequests: number): RateLimitDecision {
    const now = Date.now();
    const existing = this.buckets.get(key);

    if (!existing || now >= existing.resetAtMs) {
      const resetAtMs = now + windowMs;
      this.buckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        resetAtMs,
      };
    }

    existing.count += 1;
    const allowed = existing.count <= maxRequests;
    return {
      allowed,
      remaining: Math.max(0, maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
    };
  }

  dispose(): void {
    clearInterval(this.cleanupInterval);
    this.buckets.clear();
  }
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
  store?: RateLimitStore;
  keyGenerator?: (c: Context<AppEnv>) => string;
}

function defaultClientKey(c: Context<AppEnv>): string {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const firstIp = forwarded.split(',')[0]?.trim();
    if (firstIp) return firstIp;
  }
  return c.req.header('x-real-ip')?.trim() ?? 'unknown';
}

export function createRateLimiter(options: RateLimitOptions): MiddlewareHandler<AppEnv> {
  const store = options.store ?? new InMemoryRateLimitStore();
  const keyPrefix = options.keyPrefix ?? 'global';
  const keyGenerator = options.keyGenerator ?? defaultClientKey;

  return async (c, next) => {
    const key = `${keyPrefix}:${keyGenerator(c)}`;
    const decision = await store.consume(key, options.windowMs, options.maxRequests);

    const retryAfterSeconds = Math.max(1, Math.ceil((decision.resetAtMs - Date.now()) / 1000));
    c.header('RateLimit-Limit', String(options.maxRequests));
    c.header('RateLimit-Remaining', String(decision.remaining));
    c.header('RateLimit-Reset', String(retryAfterSeconds));

    if (!decision.allowed) {
      c.header('Retry-After', String(retryAfterSeconds));
      throw new TooManyRequestsError(retryAfterSeconds);
    }

    await next();
  };
}
