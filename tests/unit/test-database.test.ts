import { describe, expect, it } from 'vitest';
import { assertNotAppDatabase, testDatabaseUrlFor } from '../helpers/test-database.js';

const app = 'postgresql://user:secret@ep-one-pooler.region.example.test/main?sslmode=require';

describe('test database guard', () => {
  it('refuses the app database, pooled or direct, and keeps the address out of the message', () => {
    for (const url of [app, 'postgresql://other:pw@ep-one.region.example.test:5432/main']) {
      expect(() => assertNotAppDatabase(url, [undefined, app])).toThrow('same database as the app');
    }
    expect(() => assertNotAppDatabase(app, [app])).not.toThrow(/secret|ep-one/);
  });

  it('allows another branch or another database', () => {
    assertNotAppDatabase('postgresql://user:secret@ep-two.region.example.test/main', [app]);
    assertNotAppDatabase('postgresql://user:secret@ep-one.region.example.test/throwaway', [app]);
  });

  it('points test:db at a separate database on the same server, over the direct address', () => {
    const url = testDatabaseUrlFor(app);
    expect(url).toBe('postgresql://user:secret@ep-one.region.example.test/erp_test?sslmode=require');
    assertNotAppDatabase(url, [app]);
  });
});
