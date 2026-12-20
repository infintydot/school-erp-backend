import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import {
  academicYears,
  bellPeriods,
  bellSchedules,
  classes,
  staffProfiles,
  subjects,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';
import type { TimetableActor } from './timetable.access.js';
import { assertNoNewClashes, deferClashRules, DRAFT } from './timetable.clashes.js';
import { currentTable, lockTimetable, openDraft } from './timetable.draft.js';
import type { AutofillLesson } from './timetable.schemas.js';
import { solveTimetable, type MissingReason, type SolverCell } from './timetable.solver.js';

/**
 * Auto-fill in two steps. The preview only reads, so nobody waits while it calculates. Adding the lessons
 * checks every rule again, because someone may have changed the timetable since the preview.
 */

export interface AutofillPreview {
  lessons: AutofillLesson[];
  classes: Array<{ classId: string; className: string; added: number; stillEmpty: number }>;
  /** Lessons that do not fit anywhere. */
  missing: Array<{ className: string; subjectName: string; teacherName: string; count: number; reason: MissingReason }>;
  /** Subjects that were left out because they have no weekly number. */
  noWeeklyNumber: Array<{ className: string; subjects: string[] }>;
  /** Classes that cannot be filled yet. */
  notReady: Array<{ className: string; reason: 'no_bell_schedule' | 'no_subject_teachers' }>;
}

/** Teaching periods of these bell schedules, for every working day. */
async function loadCells(db: TenantDb, scheduleIds: string[]): Promise<Map<string, SolverCell[]>> {
  const cells = new Map<string, SolverCell[]>();
  if (scheduleIds.length === 0) return cells;
  const rows = await db
    .select({
      scheduleId: bellSchedules.id,
      workingDays: bellSchedules.workingDays,
      period: bellPeriods.periodNumber,
      startTime: bellPeriods.startTime,
      endTime: bellPeriods.endTime,
    })
    .from(bellPeriods)
    .innerJoin(bellSchedules, eq(bellSchedules.id, bellPeriods.scheduleId))
    .where(and(inArray(bellSchedules.id, scheduleIds), isNotNull(bellPeriods.periodNumber)))
    .orderBy(asc(bellPeriods.startTime));
  for (const { scheduleId, workingDays, period, startTime, endTime } of rows) {
    const list = cells.get(scheduleId) ?? [];
    for (const day of workingDays) list.push({ day, period: period!, startTime, endTime });
    cells.set(scheduleId, list);
  }
  return cells;
}

/** Reads everything the solver needs. Without a class: all classes of the current academic year. */
export async function loadAutofill(db: TenantDb, classId?: string) {
  const classRows = await db
    .select({
      id: classes.id,
      className: sql<string>`${classes.gradeName} || '-' || ${classes.section}`,
      yearId: classes.academicYearId,
      scheduleId: classes.bellScheduleId,
    })
    .from(classes)
    .innerJoin(academicYears, eq(academicYears.id, classes.academicYearId))
    .where(classId ? eq(classes.id, classId) : eq(academicYears.isCurrent, true))
    .orderBy(asc(classes.displayOrder), asc(classes.gradeName), asc(classes.section));
  const yearId = classRows[0]?.yearId;
  if (!yearId) {
    if (classId) throw new NotFoundError('Class not found');
    throw new BadRequestError('There are no classes in the current academic year. Mark the right year as current first.');
  }
  const classIds = classRows.map((c) => c.id);
  const cellsQuery = loadCells(db, [...new Set(classRows.flatMap((c) => c.scheduleId ?? []))]);
  const assignmentsQuery = db
    .select({
      classId: subjectTeacherAssignments.classId,
      subjectId: subjects.id,
      subjectName: subjects.name,
      staffId: staffProfiles.id,
      teacherName: staffProfiles.fullName,
      weeklyPeriods: subjectTeacherAssignments.weeklyPeriods,
    })
    .from(subjectTeacherAssignments)
    .innerJoin(subjects, eq(subjects.id, subjectTeacherAssignments.subjectId))
    .innerJoin(staffProfiles, eq(staffProfiles.id, subjectTeacherAssignments.staffId))
    .where(
      and(
        inArray(subjectTeacherAssignments.classId, classIds),
        eq(subjectTeacherAssignments.academicYearId, yearId),
      ),
    )
    .orderBy(asc(subjects.name));
  const slotsQuery = currentTable(db).then((table) =>
    db
      .select({
        classId: table.classId,
        subjectId: table.subjectId,
        staffId: table.staffId,
        day: table.dayOfWeek,
        startTime: table.startTime,
        endTime: table.endTime,
      })
      .from(table)
      .where(eq(table.academicYearId, yearId)),
  );
  const [cells, assignments, slots] = await Promise.all([cellsQuery, assignmentsQuery, slotsQuery]);
  return { classRows, cells, assignments, slots };
}

/** Works out where the missing lessons can go. Changes nothing. */
export async function previewAutofill(data: Awaited<ReturnType<typeof loadAutofill>>): Promise<AutofillPreview> {
  const { classRows, cells, assignments, slots } = data;
  const solverClasses = classRows.map((c) => {
    const own = slots.filter((slot) => slot.classId === c.id);
    return {
      id: c.id,
      emptyCells: (cells.get(c.scheduleId ?? '') ?? []).filter(
        (cell) =>
          !own.some((s) => s.day === cell.day && s.startTime < cell.endTime && cell.startTime < s.endTime),
      ),
    };
  });
  const ready = new Set(classRows.filter((c) => c.scheduleId).map((c) => c.id));
  const needs = assignments.flatMap(({ classId, subjectId, staffId, weeklyPeriods }) => {
    if (!weeklyPeriods || !ready.has(classId)) return [];
    const placed = slots.filter((s) => s.classId === classId && s.subjectId === subjectId).length;
    return placed < weeklyPeriods ? [{ classId, subjectId, staffId, count: weeklyPeriods - placed }] : [];
  });
  const { placed, missing } = await solveTimetable({ classes: solverClasses, needs, fixed: slots });

  const nameOf = new Map(classRows.map((c) => [c.id, c.className]));
  const ofClass = (classId: string) => assignments.filter((a) => a.classId === classId);
  return {
    lessons: placed.map(({ classId, subjectId, day, period }) => ({ classId, subjectId, day, period })),
    classes: solverClasses
      .map((c) => {
        const added = placed.filter((l) => l.classId === c.id).length;
        return { classId: c.id, className: nameOf.get(c.id)!, added, stillEmpty: c.emptyCells.length - added };
      })
      .filter((c) => ready.has(c.classId)),
    missing: missing.map(({ classId, subjectId, count, reason }) => {
      const { subjectName, teacherName } = ofClass(classId).find((a) => a.subjectId === subjectId)!;
      return { className: nameOf.get(classId)!, subjectName, teacherName, count, reason };
    }),
    noWeeklyNumber: classRows.flatMap((c) => {
      const left = ofClass(c.id).filter((a) => !a.weeklyPeriods);
      return ready.has(c.id) && left.length > 0
        ? [{ className: c.className, subjects: left.map((a) => a.subjectName) }]
        : [];
    }),
    notReady: classRows.flatMap((c): AutofillPreview['notReady'] => {
      if (!c.scheduleId) return [{ className: c.className, reason: 'no_bell_schedule' }];
      return ofClass(c.id).length === 0 ? [{ className: c.className, reason: 'no_subject_teachers' }] : [];
    }),
  };
}

const outdated = () =>
  new ConflictError('The timetable changed since this preview, so nothing was added. Preview again.');

/** Adds the previewed lessons to the draft, all of them or none. Never replaces a lesson. */
export async function applyAutofill(db: TenantDb, lessons: AutofillLesson[], actor: TimetableActor): Promise<void> {
  await lockTimetable(db);
  const classIds = [...new Set(lessons.map((l) => l.classId))];
  const classRows = await db
    .select({ id: classes.id, yearId: classes.academicYearId, scheduleId: classes.bellScheduleId })
    .from(classes)
    .where(inArray(classes.id, classIds));
  const cells = await loadCells(db, [...new Set(classRows.flatMap((c) => c.scheduleId ?? []))]);
  const assignments = await db
    .select({
      classId: subjectTeacherAssignments.classId,
      yearId: subjectTeacherAssignments.academicYearId,
      subjectId: subjectTeacherAssignments.subjectId,
      staffId: subjectTeacherAssignments.staffId,
    })
    .from(subjectTeacherAssignments)
    .where(inArray(subjectTeacherAssignments.classId, classIds));

  const rows = lessons.map(({ classId, subjectId, day, period }) => {
    const cls = classRows.find((c) => c.id === classId);
    const cell = cells.get(cls?.scheduleId ?? '')?.find((c) => c.day === day && c.period === period);
    const assignment = assignments.find(
      (a) => a.classId === classId && a.subjectId === subjectId && a.yearId === cls?.yearId,
    );
    if (!cls || !cell || !assignment) throw outdated();
    return {
      academicYearId: cls.yearId,
      classId,
      subjectId,
      staffId: assignment.staffId,
      dayOfWeek: day,
      periodNumber: period,
      startTime: cell.startTime,
      endTime: cell.endTime,
    };
  });

  await openDraft(db, actor);
  await deferClashRules(db);
  try {
    for (let i = 0; i < rows.length; i += 1000) await db.insert(DRAFT).values(rows.slice(i, i + 1000));
  } catch (err) {
    if (pgErrorCode(err) === '23505') throw outdated(); // a period was filled in the meantime
    throw err;
  }
  // Only for subjects that got a lesson just now (created_at is the start of this save).
  const { rows: tooMany } = await db.execute(sql`
    SELECT 1 FROM ${DRAFT} d
    JOIN subject_teacher_assignments a
      ON a.class_id = d.class_id AND a.subject_id = d.subject_id AND a.academic_year_id = d.academic_year_id
    WHERE ${inArray(sql`d.class_id`, classIds)}
    GROUP BY a.id, a.weekly_periods
    HAVING count(*) > a.weekly_periods
       AND bool_or(d.created_at = now())
    LIMIT 1`);
  if (tooMany.length > 0) throw outdated();
  await assertNoNewClashes(db, DRAFT, classIds);
}
