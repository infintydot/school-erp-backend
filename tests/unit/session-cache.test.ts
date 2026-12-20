import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAuthContext } from '../../src/auth/auth.js';
import { CachedSessionResolver } from '../../src/auth/session-cache.js';

const headers = (token?: string) => new Headers(token ? { cookie: `a=1; schoolerp.session_token=${token}; b=2` } : {});
const session = (id: string, minutes = 60) =>
  ({ user: { id }, session: { id, expiresAt: new Date(Date.now() + minutes * 60_000) } }) as ResolvedAuthContext;

describe('session cache', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks once for requests that arrive together, and again after a minute', async () => {
    const getSession = vi.fn(async () => session('u1'));
    const cache = new CachedSessionResolver({ getSession });
    await Promise.all([1, 2, 3].map(() => cache.getSession(headers('t1'))));
    expect((await cache.getSession(headers('t1')))?.user.id).toBe('u1');
    expect(getSession).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await cache.getSession(headers('t1'));
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it('never mixes people up, and does not remember requests without a session', async () => {
    const getSession = vi.fn(async (h: Headers) => {
      const token = /session_token=(\w+)/.exec(h.get('cookie') ?? '')?.[1];
      return token && token !== 'bad' ? session(token) : null;
    });
    const cache = new CachedSessionResolver({ getSession });
    expect((await cache.getSession(headers('anna')))?.user.id).toBe('anna');
    expect((await cache.getSession(headers('ben')))?.user.id).toBe('ben');
    for (const h of [headers('bad'), headers('bad'), headers(), headers()]) expect(await cache.getSession(h)).toBeNull();
    expect(getSession).toHaveBeenCalledTimes(6);
  });

  it('forgets on sign-out, after an error, and when the session itself ends', async () => {
    const getSession = vi.fn<() => Promise<ResolvedAuthContext | null>>(async () => session('u1'));
    const cache = new CachedSessionResolver({ getSession });
    await cache.getSession(headers('t1'));
    cache.clear();
    getSession.mockResolvedValueOnce(null);
    expect(await cache.getSession(headers('t1'))).toBeNull();

    getSession.mockRejectedValueOnce(new Error('database down'));
    await expect(cache.getSession(headers('t2'))).rejects.toThrow('database down');
    expect((await cache.getSession(headers('t2')))?.user.id).toBe('u1');

    getSession.mockResolvedValueOnce(session('short', 0.5));
    await cache.getSession(headers('t3'));
    vi.advanceTimersByTime(31_000);
    getSession.mockResolvedValueOnce(null);
    expect(await cache.getSession(headers('t3'))).toBeNull();
  });
});
