import { describe, expect, it } from 'vitest';
import { buildRegisters } from '../../src/modules/teachers/class-registers.js';

const classA = { classId: 'a', gradeName: '6', section: 'A' };
const classB = { classId: 'b', gradeName: '6', section: 'B' };
const record = (classId: string, studentId: string, status: string) => ({ classId, studentId, fullName: studentId, status });
const first = { classId: 'a', name: 'Own', phone: '1', coverName: null, coverPhone: null, subjectName: 'Maths' };

describe('buildRegisters', () => {
  it('counts late as present and everything else as absent', () => {
    const [a] = buildRegisters(
      [classA],
      [record('a', 's1', 'present'), record('a', 's2', 'late'), record('a', 's3', 'absent'), record('a', 's4', 'excused')],
      [first],
    );
    expect(a).toMatchObject({ marked: true, present: 2, absent: 2 });
    expect(a!.away.map((s) => s.studentId)).toEqual(['s2', 's3', 's4']);
  });

  it('keeps classes without a register, in the given order', () => {
    const rows = buildRegisters([classB, classA], [record('a', 's1', 'present')], []);
    expect(rows.map((r) => [r.classId, r.marked])).toEqual([['b', false], ['a', true]]);
    expect(rows[0]).toMatchObject({ present: 0, absent: 0, taker: null, away: [] });
  });

  it('names the cover teacher, with their own phone, when the first teacher is away', () => {
    const covered = { ...first, coverName: 'Cover', coverPhone: null };
    expect(buildRegisters([classA], [], [first])[0]!.taker).toEqual({ name: 'Own', phone: '1', subjectName: 'Maths' });
    expect(buildRegisters([classA], [], [covered])[0]!.taker).toEqual({ name: 'Cover', phone: null, subjectName: 'Maths' });
  });
});
