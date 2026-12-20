import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { tenantSchema } from '../../src/db/schemas/tenant.schema.js';
import { moveLesson, placeLesson, removeLesson } from '../../src/modules/timetable/timetable.draft.js';

/**
 * Edits start several queries together to save trips to the database. They run in the order they are sent,
 * so this checks that order: lock first, and the clash check only after the change.
 */
const ID = '11111111-1111-4111-8111-111111111111';
const admin = { userId: 'u', effectiveRoles: ['SCHOOL_ADMIN' as const] };
const lesson = [ID, ID, ID, ID, ID, 1, 1, '09:00', '09:45', null, false, '2026-01-01'];
const kinds: Array<[RegExp, string, unknown[][]]> = [
  [/pg_advisory_xact_lock/, 'lock', []],
  [/WITH started/, 'open draft', []],
  [/SET CONSTRAINTS/, 'defer', []],
  [/^delete/, 'delete', [lesson]],
  [/^insert/, 'insert', []],
  [/SET legacy_clash = FALSE/, 'clear', []],
  [/"slot_a"/, 'clash check', []],
  [/count\(\*\)/, 'count', [[1]]],
  [/from "bell_periods"/, 'bells', [['09:00', '09:45', [1, 2]]]],
  [/from "subject_teacher_assignments"/, 'assignment', [[ID, 5]]],
  [/from "classes"/, 'class', [[ID, ID]]],
];

async function order(edit: (db: never) => Promise<void>): Promise<string[]> {
  const sent: string[] = [];
  const client = {
    query: async (config: { text: string }) => {
      const kind = kinds.find(([pattern]) => pattern.test(config.text));
      if (!kind) throw new Error(`Unexpected query: ${config.text}`);
      sent.push(kind[1]);
      return { rows: kind[2], rowCount: kind[2].length };
    },
  };
  await edit(drizzle(client as unknown as pg.Client, { schema: tenantSchema }) as never);
  return sent;
}
const before = (sent: string[], first: string, second: string) => {
  expect(sent).toContain(first);
  expect(sent).toContain(second);
  expect(sent.lastIndexOf(first)).toBeLessThan(sent.indexOf(second));
};

describe('order of a timetable edit', () => {
  const cell = { day: 1, period: 1 };

  it('places a lesson', async () => {
    const sent = await order((db) => placeLesson(db, ID, cell, { subjectId: ID }, admin));
    expect(sent.slice(0, 2)).toEqual(['lock', 'class']);
    before(sent, 'open draft', 'delete');
    before(sent, 'defer', 'insert');
    before(sent, 'delete', 'insert');
    before(sent, 'insert', 'count');
    before(sent, 'insert', 'clash check');
    before(sent, 'insert', 'clear');
  });

  it('moves a lesson', async () => {
    const sent = await order((db) => moveLesson(db, ID, cell, { day: 2, period: 1 }, admin));
    expect(sent.slice(0, 2)).toEqual(['lock', 'class']);
    before(sent, 'open draft', 'delete');
    before(sent, 'delete', 'insert');
    before(sent, 'insert', 'clash check');
    before(sent, 'insert', 'clear');
  });

  it('removes a lesson', async () => {
    const sent = await order((db) => removeLesson(db, ID, cell, admin));
    expect(sent.slice(0, 2)).toEqual(['lock', 'class']);
    before(sent, 'open draft', 'delete');
    before(sent, 'delete', 'clear');
  });
});
