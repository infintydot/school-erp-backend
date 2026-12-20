import type { ResolvedAuthContext, SessionResolver } from './auth.js';

const MAX_ENTRIES = 5_000;

/**
 * Remembers who a session cookie belongs to for a short time, so the pages of one person do not ask the
 * database again for every request. Changes to a person's roles or access take effect within `ttlMs`.
 */
export class CachedSessionResolver implements SessionResolver {
  private readonly entries = new Map<string, { value: Promise<ResolvedAuthContext | null>; expiresAt: number }>();

  constructor(
    private readonly resolver: SessionResolver,
    private readonly ttlMs = 60_000,
  ) {}

  async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
    const token = /(?:^|;\s*)(?:__Secure-)?[\w-]+\.session_token=([^;]+)/.exec(headers.get('cookie') ?? '')?.[1];
    if (!token) return this.resolver.getSession(headers);

    const known = this.entries.get(token);
    if (known && Date.now() < known.expiresAt) {
      const session = await known.value;
      if (session && session.session.expiresAt.getTime() > Date.now()) return session;
    }
    // The oldest entry goes first, because a Map keeps the order of insertion.
    if (this.entries.size >= MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    const entry = { value: this.resolver.getSession(headers), expiresAt: Date.now() + this.ttlMs };
    this.entries.delete(token);
    this.entries.set(token, entry);
    const forget = () => {
      if (this.entries.get(token) === entry) this.entries.delete(token);
    };
    try {
      const session = await entry.value;
      if (!session) forget();
      return session;
    } catch (err) {
      forget();
      throw err;
    }
  }

  /** Call after signing out or changing a password, which end sessions at once. */
  clear(): void {
    this.entries.clear();
  }
}
