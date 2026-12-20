import { describe, expect, it } from 'vitest';
import { summarizeAttendance } from '../../src/modules/teachers/attendance-summary.js';

describe('summarizeAttendance', () => {
  it('counts late as at school and excused as away', () => {
    const rows = ['present', 'present', 'late', 'absent', 'excused'].map((status) => ({ status }));
    expect(summarizeAttendance(rows)).toEqual({ totalDays: 5, presentDays: 2, absentDays: 1, lateDays: 1, attendancePercentage: 60 });
  });

  it('is zero, not an error, before the first register', () => {
    expect(summarizeAttendance([]).attendancePercentage).toBe(0);
  });
});
