import { describe, expect, it } from 'vitest';
import { solveTimetable, type SolverCell, type SolverInput, type SolverResult } from '../../src/modules/timetable/timetable.solver.js';

const time = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const week = (days: number, periods: number, from = 9 * 60, length = 45): SolverCell[] =>
  Array.from({ length: days * periods }, (_, i) => {
    const period = (i % periods) + 1;
    const start = from + (period - 1) * length;
    return { day: Math.floor(i / periods) + 1, period, startTime: time(start), endTime: time(start + length) };
  });

/** Fails when a class or teacher is booked twice, a lesson is outside the empty periods, or the count is wrong. */
function check(input: SolverInput, result: SolverResult) {
  const booked = input.fixed.map((f) => ({ ...f, isNew: false }));
  for (const lesson of result.placed) {
    const cell = input.classes
      .find((c) => c.id === lesson.classId)!
      .emptyCells.find((c) => c.day === lesson.day && c.period === lesson.period);
    const need = input.needs.find((n) => n.classId === lesson.classId && n.subjectId === lesson.subjectId);
    expect(cell).toBeDefined();
    const entry = { ...lesson, ...cell!, staffId: need!.staffId, isNew: true };
    const clash = booked.find(
      (b) =>
        b.day === entry.day && b.startTime < entry.endTime && entry.startTime < b.endTime &&
        (b.classId === entry.classId || b.staffId === entry.staffId),
    );
    expect(clash).toBeUndefined();
    booked.push(entry);
  }
  for (const need of input.needs) {
    const same = (l: { classId: string; subjectId: string }) => l.classId === need.classId && l.subjectId === need.subjectId;
    expect(result.placed.filter(same).length + (result.missing.find(same)?.count ?? 0)).toBe(need.count);
  }
}

describe('timetable solver', () => {
  it('fills a whole school where most weeks are completely full', async () => {
    // 30 classes, 8 subjects, 40 periods a week. Each teacher has 4 or 5 classes, up to 36 of 40 periods.
    const weekly = [7, 7, 6, 6, 5, 4, 3, 2];
    const perTeacher = [5, 5, 6, 6, 6, 8, 10, 15];
    const classes = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, emptyCells: week(5, 8) }));
    const input: SolverInput = {
      classes,
      fixed: [],
      needs: classes.flatMap(({ id }, c) =>
        weekly.map((count, s) => ({
          classId: id, subjectId: `s${s}`, staffId: `t${s}-${Math.floor(c / perTeacher[s]!)}`, count,
        })),
      ),
    };
    const result = await solveTimetable(input);
    check(input, result);
    expect(result.missing).toEqual([]);
    // Five or fewer periods a week never share a day; seven means at most two on a day.
    const onDay = new Map<string, number>();
    for (const l of result.placed) {
      const key = `${l.classId}/${l.subjectId}/${l.day}`;
      onDay.set(key, (onDay.get(key) ?? 0) + 1);
    }
    expect(Math.max(...onDay.values())).toBeLessThanOrEqual(2);
  }, 20_000);

  it('moves its own lessons out of the way to fit a teacher who is rarely free', async () => {
    const cells = week(1, 3);
    const input: SolverInput = {
      classes: [{ id: 'A', emptyCells: cells }, { id: 'B', emptyCells: cells }],
      fixed: [{ classId: 'C', subjectId: 'x', staffId: 'rare', day: 1, startTime: '09:45', endTime: '11:15' }],
      needs: [
        { classId: 'A', subjectId: 'maths', staffId: 'm', count: 2 },
        { classId: 'A', subjectId: 'music', staffId: 'rare', count: 1 },
        { classId: 'B', subjectId: 'maths', staffId: 'm', count: 1 },
      ],
    };
    const result = await solveTimetable(input);
    check(input, result);
    expect(result.missing).toEqual([]);
    expect(result.placed).toContainEqual({ classId: 'A', subjectId: 'music', day: 1, period: 1 });
  });

  it('compares teachers by time when classes follow different bells', async () => {
    const input: SolverInput = {
      classes: [
        { id: 'senior', emptyCells: week(1, 2) }, // 09:00 to 10:30
        { id: 'junior', emptyCells: week(1, 2, 8 * 60 + 30) }, // 08:30 to 10:00
      ],
      fixed: [],
      needs: [
        { classId: 'senior', subjectId: 's', staffId: 't', count: 1 },
        { classId: 'junior', subjectId: 's', staffId: 't', count: 1 },
      ],
    };
    const result = await solveTimetable(input);
    check(input, result);
    expect(result.placed).toHaveLength(2);
  });

  it('places as many as it can and says why the rest do not fit', async () => {
    const input: SolverInput = {
      classes: [{ id: 'full', emptyCells: week(1, 2) }, { id: 'busy', emptyCells: week(1, 4) }],
      fixed: [{ classId: 'x', subjectId: 's', staffId: 'b', day: 1, startTime: '09:00', endTime: '11:15' }],
      needs: [
        { classId: 'full', subjectId: 's', staffId: 'a', count: 3 },
        { classId: 'busy', subjectId: 's', staffId: 'b', count: 2 },
      ],
    };
    const result = await solveTimetable(input);
    check(input, result);
    expect(result.placed).toHaveLength(3);
    expect(result.missing).toEqual([
      { classId: 'full', subjectId: 's', staffId: 'a', count: 1, reason: 'class_full' },
      { classId: 'busy', subjectId: 's', staffId: 'b', count: 1, reason: 'teacher_busy' },
    ]);
  });

  it('spreads a subject over the week, counting lessons that are already there', async () => {
    const input: SolverInput = {
      classes: [{ id: 'A', emptyCells: week(5, 4).filter((c) => !(c.day === 2 && c.period === 1)) }],
      fixed: [{ classId: 'A', subjectId: 's', staffId: 't', day: 2, startTime: '09:00', endTime: '09:45' }],
      needs: [{ classId: 'A', subjectId: 's', staffId: 't', count: 4 }],
    };
    const result = await solveTimetable(input);
    check(input, result);
    expect(result.placed.map((l) => l.day).sort()).toEqual([1, 3, 4, 5]);
  });
});
