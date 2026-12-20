import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ log: [] as string[], commit: () => Promise.resolve({ rows: [] }) as Promise<unknown> }));
vi.mock('../../src/db/client.js', () => ({
  getRuntimePool: () => ({
    connect: async () => ({
      query: (q: string | { text: string }) => {
        const text = typeof q === 'string' ? q : q.text;
        state.log.push(text);
        if (text.includes('broken')) return Promise.reject(new Error('broken query'));
        return text === 'COMMIT' ? state.commit() : Promise.resolve({ rows: [], rowCount: 0 });
      },
      release: (err?: Error) => state.log.push(err ? 'release broken' : 'release'),
    }),
  }),
}));
const { withTenantDb } = await import('../../src/db/tenant/tenant-db.js');
const SCHEMA = 'tenant_unit_test';

describe('school transactions', () => {
  beforeEach(() => {
    state.log = [];
    state.commit = () => Promise.resolve({ rows: [] });
  });

  it('sets the school together with BEGIN, before anything else', async () => {
    await withTenantDb(SCHEMA, (db) => db.execute(sql`SELECT 1`));
    expect(state.log[0]).toBe(`BEGIN; SET LOCAL search_path TO "${SCHEMA}"`);
    await vi.waitFor(() => expect(state.log.slice(1)).toEqual(['SELECT 1', 'COMMIT', 'release']));
  });

  it('waits for the commit after a change, but not after only reading', async () => {
    state.commit = () => new Promise(() => {});
    await withTenantDb(SCHEMA, (db) => db.execute(sql`SELECT 1`)); // returns although the commit never ends
    state.commit = () => Promise.reject(new Error('commit failed'));
    for (const change of [sql`UPDATE a SET b = 1`, sql`WITH x AS (DELETE FROM a) SELECT 1`]) {
      await expect(withTenantDb(SCHEMA, (db) => db.execute(change))).rejects.toThrow('commit failed');
    }
  });

  it('stops other running work once one query fails, before the connection is used again', async () => {
    let late: Promise<unknown> = Promise.resolve();
    await expect(
      withTenantDb(SCHEMA, (db) => {
        late = new Promise((resolve) => setTimeout(resolve, 20)).then(() => db.execute(sql`DELETE FROM a`));
        late.catch(() => {});
        return Promise.all([db.execute(sql`SELECT broken`), late]);
      }),
    ).rejects.toThrow();
    await expect(late).rejects.toThrow();
    expect(state.log.slice(-2)).toEqual(['ROLLBACK', 'release']);
    expect(state.log.join()).not.toContain('DELETE');
  });
});
