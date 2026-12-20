import { setImmediate as nextTurn } from 'node:timers/promises';

/**
 * Finds places for missing lessons. Knows nothing about the database: it gets the empty periods, the
 * lessons still needed and the lessons that must stay, and returns where each new lesson goes.
 *
 * Method: take an unplaced lesson and put it in the cheapest period. If that pushes out other new lessons,
 * they go back in the queue, and pushing the same lesson out again costs more each time, so the search
 * does not go in circles. Lessons that were already in the timetable never move.
 */

export interface SolverCell {
  day: number;
  period: number;
  startTime: string;
  endTime: string;
}

export interface SolverInput {
  classes: Array<{ id: string; emptyCells: SolverCell[] }>;
  /** Lessons still to place, per class and subject. */
  needs: Array<{ classId: string; subjectId: string; staffId: string; count: number }>;
  /** Lessons that stay where they are, also those of classes that are not being filled. */
  fixed: Array<{ classId: string; subjectId: string; staffId: string; day: number; startTime: string; endTime: string }>;
}

export interface SolverResult {
  placed: Array<{ classId: string; subjectId: string; day: number; period: number }>;
  missing: Array<{ classId: string; subjectId: string; staffId: string; count: number; reason: MissingReason }>;
}

/** The class has no empty period left, or its teacher is taken in every one that is left. */
export type MissingReason = 'class_full' | 'teacher_busy';

interface Cell extends SolverCell {
  lesson: Lesson | null;
}
interface Lesson {
  subjectKey: string;
  classId: string;
  subjectId: string;
  staffId: string;
  /** The empty periods in which the teacher has no fixed lesson. */
  options: Cell[];
  pushedOut: number;
  cell: Cell | null;
}

const overlaps = (a: { startTime: string; endTime: string }, b: { startTime: string; endTime: string }) =>
  a.startTime < b.endTime && b.startTime < a.endTime;

/** The same input always gives the same timetable. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STEPS_PER_TURN = 250;

export async function solveTimetable(input: SolverInput, maxMs = 5_000): Promise<SolverResult> {
  const random = seededRandom(1);
  const deadline = performance.now() + maxMs;

  // How often a subject is on a day in a class, and which lessons a teacher has on a day.
  const subjectDays = new Map<string, number[]>();
  const teacherDays = new Map<string, Lesson[][]>();
  const fixedLoad = new Map<string, number[]>();
  const perDay = (map: Map<string, number[]>, key: string) => {
    let days = map.get(key);
    if (!days) map.set(key, (days = new Array<number>(8).fill(0)));
    return days;
  };
  const lessonsOf = (staffId: string) => {
    let days = teacherDays.get(staffId);
    if (!days) teacherDays.set(staffId, (days = Array.from({ length: 8 }, () => [])));
    return days;
  };

  const fixedByTeacher = new Map<string, SolverInput['fixed']>();
  for (const lesson of input.fixed) {
    const list = fixedByTeacher.get(lesson.staffId);
    if (list) list.push(lesson);
    else fixedByTeacher.set(lesson.staffId, [lesson]);
    perDay(subjectDays, `${lesson.classId}/${lesson.subjectId}`)[lesson.day]! += 1;
    perDay(fixedLoad, lesson.staffId)[lesson.day]! += 1;
  }

  const cells = new Map(input.classes.map((c) => [c.id, c.emptyCells.map((cell): Cell => ({ ...cell, lesson: null }))]));
  const lessons: Lesson[] = input.needs.flatMap((need) => {
    const fixed = fixedByTeacher.get(need.staffId) ?? [];
    const options = (cells.get(need.classId) ?? []).filter(
      (cell) => !fixed.some((lesson) => lesson.day === cell.day && overlaps(lesson, cell)),
    );
    return Array.from({ length: need.count }, () => ({
      subjectKey: `${need.classId}/${need.subjectId}`,
      classId: need.classId,
      subjectId: need.subjectId,
      staffId: need.staffId,
      options,
      pushedOut: 0,
      cell: null,
    }));
  });

  const put = (lesson: Lesson, cell: Cell) => {
    lesson.cell = cell;
    cell.lesson = lesson;
    lessonsOf(lesson.staffId)[cell.day]!.push(lesson);
    perDay(subjectDays, lesson.subjectKey)[cell.day]! += 1;
  };
  const take = (lesson: Lesson) => {
    const cell = lesson.cell!;
    const day = lessonsOf(lesson.staffId)[cell.day]!;
    day.splice(day.indexOf(lesson), 1);
    perDay(subjectDays, lesson.subjectKey)[cell.day]! -= 1;
    cell.lesson = null;
    lesson.cell = null;
    return cell;
  };
  /** New lessons of this teacher at the same time as this cell. */
  const teacherClashes = (staffId: string, cell: Cell) =>
    lessonsOf(staffId)[cell.day]!.filter((other) => overlaps(other.cell!, cell));
  /** What makes a good week: a subject on different days, free periods at the end, even days for teachers. */
  const discomfort = (lesson: Lesson, cell: Cell) =>
    perDay(subjectDays, lesson.subjectKey)[cell.day]! * 20 +
    cell.period * 0.5 +
    (lessonsOf(lesson.staffId)[cell.day]!.length + perDay(fixedLoad, lesson.staffId)[cell.day]!) * 0.3;

  // Lessons with no possible period at all would only keep pushing others around.
  const queue = lessons.filter((l) => l.options.length > 0).sort((a, b) => b.options.length - a.options.length);
  let best = new Map<Lesson, Cell>();
  let sinceBest = 0;
  const patience = 5_000 + lessons.length * 40;
  for (let step = 1; queue.length > 0 && sinceBest < patience; step += 1, sinceBest += 1) {
    if (step % STEPS_PER_TURN === 0) {
      await nextTurn(); // let the server answer other requests
      if (performance.now() > deadline) break;
    }
    // The first round goes from hardest to easiest; after that any waiting lesson may be next.
    const index = step <= lessons.length ? queue.length - 1 : Math.floor(random() * queue.length);
    const [lesson] = queue.splice(index, 1) as [Lesson];
    let choice: { cell: Cell; out: Lesson[] } | null = null;
    let lowest = Infinity;
    for (const cell of lesson.options) {
      const out = teacherClashes(lesson.staffId, cell);
      if (cell.lesson && !out.includes(cell.lesson)) out.push(cell.lesson);
      let cost = discomfort(lesson, cell) + random();
      for (const other of out) cost += 100 * (1 + other.pushedOut);
      if (cost < lowest) {
        lowest = cost;
        choice = { cell, out };
      }
    }
    for (const other of choice!.out) {
      take(other);
      other.pushedOut += 1;
      queue.push(other);
    }
    put(lesson, choice!.cell);
    if (lessons.length - queue.length > best.size) {
      best = new Map(lessons.flatMap((l) => (l.cell ? [[l, l.cell] as const] : [])));
      sinceBest = 0;
    }
  }

  // Go back to the best moment, then place whatever still fits without pushing anything out.
  for (const lesson of lessons) if (lesson.cell) take(lesson);
  for (const [lesson, cell] of best) put(lesson, cell);
  const free = (lesson: Lesson, cell: Cell) => !cell.lesson && teacherClashes(lesson.staffId, cell).length === 0;
  for (const lesson of lessons) {
    if (lesson.cell) continue;
    const cell = lesson.options.find((option) => free(lesson, option));
    if (cell) put(lesson, cell);
  }

  // Make the week nicer: move a lesson to an empty period, or swap two lessons of the same class.
  let improved = true;
  for (let round = 0; improved && round < 20 && performance.now() < deadline; round += 1) {
    improved = false;
    for (const [index, lesson] of lessons.entries()) {
      if (index % 50 === 49) await nextTurn();
      if (!lesson.cell) continue;
      const from = take(lesson);
      const stay = discomfort(lesson, from);
      let target = from;
      let gain = 0.01;
      for (const cell of lesson.options) {
        if (cell === from) continue;
        const other = cell.lesson;
        if (!other) {
          if (!free(lesson, cell)) continue;
          const better = stay - discomfort(lesson, cell);
          if (better > gain) [target, gain] = [cell, better];
          continue;
        }
        if (other.subjectKey === lesson.subjectKey || !other.options.includes(from)) continue;
        take(other);
        const before = stay + discomfort(other, cell);
        if (free(lesson, cell) && free(other, from)) {
          put(lesson, cell);
          if (free(other, from)) {
            const after = discomfort(other, from);
            take(lesson);
            const better = before - discomfort(lesson, cell) - after;
            if (better > gain) [target, gain] = [cell, better];
          } else {
            take(lesson);
          }
        }
        put(other, cell);
      }
      const other = target.lesson;
      if (other) {
        take(other);
        put(other, from);
      }
      put(lesson, target);
      if (target !== from) improved = true;
    }
  }

  const missing = new Map<string, SolverResult['missing'][number]>();
  for (const lesson of lessons) {
    if (lesson.cell) continue;
    const entry = missing.get(lesson.subjectKey);
    if (entry) {
      entry.count += 1;
      continue;
    }
    const full = (cells.get(lesson.classId) ?? []).every((cell) => cell.lesson);
    missing.set(lesson.subjectKey, {
      classId: lesson.classId,
      subjectId: lesson.subjectId,
      staffId: lesson.staffId,
      count: 1,
      reason: full ? 'class_full' : 'teacher_busy',
    });
  }
  return {
    placed: lessons.flatMap((l) =>
      l.cell ? [{ classId: l.classId, subjectId: l.subjectId, day: l.cell.day, period: l.cell.period }] : [],
    ),
    missing: [...missing.values()],
  };
}
