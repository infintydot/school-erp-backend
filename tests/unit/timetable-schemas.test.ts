import { describe, expect, it } from 'vitest';
import { pgErrorCode } from '../../src/lib/pg-errors.js';
import { bellScheduleSchema, numberPeriods } from '../../src/modules/timetable/timetable.schemas.js';

const period = (startTime: string, endTime: string, isBreak = false) => ({ startTime, endTime, isBreak });
const parse = (periods: unknown[]) =>
  bellScheduleSchema.safeParse({ name: 'Main', workingDays: [5, 1, 1], periods });

describe('bell schedule', () => {
  it('numbers teaching periods by time and leaves breaks unnumbered', () => {
    const result = parse([period('10:00', '10:15', true), period('10:15', '11:00'), period('09:00', '10:00')]);
    expect(result.success).toBe(true);
    expect(result.data!.workingDays).toEqual([1, 5]);
    expect(numberPeriods(result.data!.periods).map((p) => [p.periodNumber, p.label])).toEqual([
      [1, 'Period 1'],
      [null, 'Break'],
      [2, 'Period 2'],
    ]);
  });

  it('refuses overlapping, backwards and break-only days', () => {
    expect(parse([period('09:00', '10:00'), period('09:45', '10:30')]).success).toBe(false);
    expect(parse([period('10:00', '09:00')]).success).toBe(false);
    expect(parse([period('09:00', '10:00', true)]).success).toBe(false);
  });
});

describe('pgErrorCode', () => {
  it('finds the code inside a wrapped error', () => {
    expect(pgErrorCode(new Error('query failed', { cause: { code: '23505' } }))).toBe('23505');
    expect(pgErrorCode({ code: 'ECONNRESET' })).toBeUndefined();
  });
});
