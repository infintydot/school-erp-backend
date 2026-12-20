/** PostgreSQL error code, also when Drizzle has wrapped the original error. */
export function pgErrorCode(err: unknown): string | undefined {
  let current = err;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = cause;
  }
  return undefined;
}
