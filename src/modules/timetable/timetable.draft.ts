import { and, asc, count, eq, isNotNull, inArray, ne, or, sql } from 'drizzle-orm';
import { alias, union } from 'drizzle-orm/pg-core';
import {
  bellPeriods,
  bellSchedules,
  classes,
  rooms,
  staffProfiles,
  subjects,
  subjectTeacherAssignments,
  timetableDrafts,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import { assertCanManageClassTimetable, type TimetableActor } from './timetable.access.js';
import {
  assertNoNewClashes,
  clearResolvedClashes,
  DAY_NAMES,
  deferClashRules,
  DRAFT,
  LIVE,
  type SlotTable,
} from './timetable.clashes.js';
import type { PlaceLessonInput } from './timetable.schemas.js';

/**
 * The school has one shared draft. It starts as a copy of the live timetable on the first edit, and
 * students, parents and attendance keep using the live one until the draft is published.
 */

export interface Cell {
  day: number;
  period: number;
}

export interface DraftStatus {
  /** Null when the live timetable has no unpublished changes. */
  startedAt: Date | null;
  changes: Array<{ classId: string; className: string; count: number }>;
}

export interface TimetableBoard {
  classId: string;
  className: string;
  schedule: {
    workingDays: number[];
    periods: Array<{ periodNumber: number | null; label: string; startTime: string; endTime: string }>;
  } | null;
  subjects: Array<{
    subjectId: string;
    subjectName: string;
    staffId: string;
    teacherName: string;
    weeklyPeriods: number | null;
  }>;
  lessons: Array<{
    dayOfWeek: number;
    periodNumber: number;
    startTime: string;
    endTime: string;
    subjectId: string;
    subjectName: string;
    staffId: string;
    teacherName: string;
    roomNumber: string | null;
  }>;
  /** Lessons of other classes that can block this class: its teachers, and every booked room. */
  busy: Array<{
    className: string;
    staffId: string;
    roomNumber: string | null;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
  }>;
  rooms: string[];
}

const SLOT_COLUMNS = sql.raw(
  'id, academic_year_id, class_id, subject_id, staff_id, day_of_week, period_number, start_time, end_time, room_number, legacy_clash, created_at',
);

/** Timetable changes of one school run one after another, so each sees the result of the last. */
export async function lockTimetable(db: TenantDb): Promise<void> {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || '.timetable', 0))`);
}

/** What editors see: the draft if there is one, otherwise the live timetable. */
export async function currentTable(db: TenantDb): Promise<SlotTable> {
  const [draft] = await db.select({ id: timetableDrafts.id }).from(timetableDrafts);
  return draft ? DRAFT : LIVE;
}

export async function openDraft(db: TenantDb, actor: TimetableActor): Promise<void> {
  await db.execute(sql`
    WITH started AS (
      INSERT INTO timetable_drafts (started_by_auth_user_id) VALUES (${actor.userId})
      ON CONFLICT DO NOTHING RETURNING id
    )
    INSERT INTO ${DRAFT} (${SLOT_COLUMNS}) SELECT ${SLOT_COLUMNS} FROM ${LIVE} WHERE EXISTS (SELECT 1 FROM started)`);
}

export async function loadDraftStatus(db: TenantDb): Promise<DraftStatus> {
  const draftQuery = db.select({ startedAt: timetableDrafts.startedAt }).from(timetableDrafts);
  const changesQuery = db.execute<{ classId: string; className: string; count: number }>(sql`
    SELECT c.id AS "classId", c.grade_name || '-' || c.section AS "className", count(*)::int AS count
    FROM timetable_slots l
    FULL JOIN timetable_draft_slots d
      ON d.class_id = l.class_id AND d.day_of_week = l.day_of_week AND d.period_number = l.period_number
    JOIN classes c ON c.id = COALESCE(l.class_id, d.class_id)
    WHERE (l.subject_id, l.staff_id, l.room_number, l.start_time, l.end_time)
      IS DISTINCT FROM (d.subject_id, d.staff_id, d.room_number, d.start_time, d.end_time)
    GROUP BY c.id, c.grade_name, c.section, c.display_order
    ORDER BY c.display_order, c.grade_name, c.section`);
  const [[draft], { rows }] = await Promise.all([draftQuery, changesQuery]);
  if (!draft) return { startedAt: null, changes: [] };
  return { startedAt: draft.startedAt, changes: rows };
}

export async function loadBoard(db: TenantDb, classId: string): Promise<TimetableBoard> {
  const classQuery = db
    .select({
      academicYearId: classes.academicYearId,
      gradeName: classes.gradeName,
      section: classes.section,
      scheduleId: classes.bellScheduleId,
      workingDays: bellSchedules.workingDays,
    })
    .from(classes)
    .leftJoin(bellSchedules, eq(bellSchedules.id, classes.bellScheduleId))
    .where(eq(classes.id, classId));
  const [[cls], table] = await Promise.all([classQuery, currentTable(db)]);
  if (!cls) throw new NotFoundError('Class not found');

  const periodsQuery = cls.scheduleId
    ? db
        .select({
          periodNumber: bellPeriods.periodNumber,
          label: bellPeriods.label,
          startTime: bellPeriods.startTime,
          endTime: bellPeriods.endTime,
        })
        .from(bellPeriods)
        .where(eq(bellPeriods.scheduleId, cls.scheduleId))
        .orderBy(asc(bellPeriods.startTime))
    : [];
  const assignedQuery = db
    .select({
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
        eq(subjectTeacherAssignments.classId, classId),
        eq(subjectTeacherAssignments.academicYearId, cls.academicYearId),
      ),
    )
    .orderBy(asc(subjects.name));
  const lessonsQuery = db
    .select({
      dayOfWeek: table.dayOfWeek,
      periodNumber: table.periodNumber,
      startTime: table.startTime,
      endTime: table.endTime,
      subjectId: table.subjectId,
      subjectName: subjects.name,
      staffId: table.staffId,
      teacherName: staffProfiles.fullName,
      roomNumber: table.roomNumber,
    })
    .from(table)
    .innerJoin(subjects, eq(subjects.id, table.subjectId))
    .innerJoin(staffProfiles, eq(staffProfiles.id, table.staffId))
    .where(eq(table.classId, classId))
    .orderBy(asc(table.dayOfWeek), asc(table.periodNumber));
  const ownSlots = alias(table, 'own_slots') as unknown as SlotTable;
  const ownTeachers = union(
    db
      .select({ staffId: subjectTeacherAssignments.staffId })
      .from(subjectTeacherAssignments)
      .where(
        and(
          eq(subjectTeacherAssignments.classId, classId),
          eq(subjectTeacherAssignments.academicYearId, cls.academicYearId),
        ),
      ),
    db.select({ staffId: ownSlots.staffId }).from(ownSlots).where(eq(ownSlots.classId, classId)),
  );
  const busyQuery = db
    .select({
      className: sql<string>`${classes.gradeName} || '-' || ${classes.section}`,
      staffId: table.staffId,
      roomNumber: table.roomNumber,
      dayOfWeek: table.dayOfWeek,
      startTime: table.startTime,
      endTime: table.endTime,
    })
    .from(table)
    .innerJoin(classes, eq(classes.id, table.classId))
    .where(
      and(
        eq(table.academicYearId, cls.academicYearId),
        ne(table.classId, classId),
        or(isNotNull(table.roomNumber), inArray(table.staffId, ownTeachers)),
      ),
    );
  const roomsQuery = db.select({ name: rooms.name }).from(rooms).orderBy(asc(rooms.name));
  const [periods, assigned, lessons, busy, roomRows] = await Promise.all([
    periodsQuery,
    assignedQuery,
    lessonsQuery,
    busyQuery,
    roomsQuery,
  ]);

  return {
    classId,
    className: `${cls.gradeName}-${cls.section}`,
    schedule: cls.workingDays ? { workingDays: cls.workingDays, periods } : null,
    subjects: assigned,
    lessons,
    busy,
    rooms: roomRows.map((room) => room.name),
  };
}

/**
 * Checks access, opens the draft and returns the class, ready for an edit.
 * Queries started together run on the one connection in the order they are sent, which saves a trip to
 * the database for each. `execute()` sends a query at once; without it, it waits until it is awaited.
 * timetable-edit-order.test.ts checks the order. Any error undoes the whole edit.
 */
async function startEdit(db: TenantDb, classId: string, actor: TimetableActor) {
  const lock = lockTimetable(db);
  const classQuery = db
    .select({ academicYearId: classes.academicYearId, scheduleId: classes.bellScheduleId })
    .from(classes)
    .where(eq(classes.id, classId));
  const [, [cls]] = await Promise.all([lock, classQuery]);
  if (!cls) throw new NotFoundError('Class not found');
  await assertCanManageClassTimetable(db, classId, actor);
  return { ...cls, draftReady: Promise.all([openDraft(db, actor), deferClashRules(db)]) };
}

/** The bell times of a cell, or an error when the class has no such period. */
async function bellTimes(db: TenantDb, scheduleId: string | null, cell: Cell) {
  if (!scheduleId) throw new BadRequestError('Choose a bell schedule for this class first');
  const [found] = await db
    .select({
      startTime: bellPeriods.startTime,
      endTime: bellPeriods.endTime,
      workingDays: bellSchedules.workingDays,
    })
    .from(bellPeriods)
    .innerJoin(bellSchedules, eq(bellSchedules.id, bellPeriods.scheduleId))
    .where(and(eq(bellPeriods.scheduleId, scheduleId), eq(bellPeriods.periodNumber, cell.period)));
  if (!found?.workingDays.includes(cell.day)) {
    throw new BadRequestError(`The bell schedule of this class has no period ${cell.period} on ${DAY_NAMES[cell.day]}`);
  }
  return { startTime: found.startTime, endTime: found.endTime };
}

const inCell = (classId: string, cell: Cell) =>
  and(eq(DRAFT.classId, classId), eq(DRAFT.dayOfWeek, cell.day), eq(DRAFT.periodNumber, cell.period));

/** Puts a subject in a cell. Its time comes from the bell schedule and its teacher from the assignment. */
export async function placeLesson(
  db: TenantDb,
  classId: string,
  cell: Cell,
  input: PlaceLessonInput,
  actor: TimetableActor,
): Promise<void> {
  const { draftReady, ...cls } = await startEdit(db, classId, actor);
  const assignmentQuery = db
    .select({ staffId: subjectTeacherAssignments.staffId, weeklyPeriods: subjectTeacherAssignments.weeklyPeriods })
    .from(subjectTeacherAssignments)
    .where(
      and(
        eq(subjectTeacherAssignments.academicYearId, cls.academicYearId),
        eq(subjectTeacherAssignments.classId, classId),
        eq(subjectTeacherAssignments.subjectId, input.subjectId),
      ),
    );
  const roomQuery = input.roomNumber
    ? db
        .select({ name: rooms.name })
        .from(rooms)
        .where(sql`lower(${rooms.name}) = lower(${input.roomNumber})`)
    : [];
  const [, times, [assignment], [room]] = await Promise.all([
    draftReady,
    bellTimes(db, cls.scheduleId, cell),
    assignmentQuery,
    roomQuery,
  ]);
  if (!assignment) throw new BadRequestError('Assign a teacher to this subject for the class first');
  if (input.roomNumber && !room) {
    throw new BadRequestError(`Room "${input.roomNumber}" is not in the school's room list`);
  }

  const replaced = db
    .delete(DRAFT)
    .where(inCell(classId, cell))
    .returning({ subjectId: DRAFT.subjectId })
    .execute();
  const added = db
    .insert(DRAFT)
    .values({
      ...times,
      academicYearId: cls.academicYearId,
      classId,
      subjectId: input.subjectId,
      staffId: assignment.staffId,
      dayOfWeek: cell.day,
      periodNumber: cell.period,
      roomNumber: room?.name ?? null,
    })
    .execute();
  const placedQuery = db
    .select({ total: count() })
    .from(DRAFT)
    .where(and(eq(DRAFT.classId, classId), eq(DRAFT.subjectId, input.subjectId)))
    .execute();
  const [[previous], , [placed]] = await Promise.all([
    replaced,
    added,
    placedQuery,
    assertNoNewClashes(db, DRAFT, [classId]),
  ]);
  const limit = assignment.weeklyPeriods;
  if (limit && previous?.subjectId !== input.subjectId && (placed?.total ?? 0) > limit) {
    throw new ConflictError(
      `This subject already has its ${limit} period(s) a week in this class. Remove one first, or raise the weekly number.`,
    );
  }
}

/** Moves a lesson to another cell of the same class. A lesson already there takes its old place. */
export async function moveLesson(
  db: TenantDb,
  classId: string,
  from: Cell,
  to: Cell,
  actor: TimetableActor,
): Promise<void> {
  const { draftReady, ...cls } = await startEdit(db, classId, actor);
  await draftReady;
  if (from.day === to.day && from.period === to.period) return;
  const [[moving], [swapped], newTimes, oldTimes] = await Promise.all([
    db.delete(DRAFT).where(inCell(classId, from)).returning(),
    db.delete(DRAFT).where(inCell(classId, to)).returning(),
    bellTimes(db, cls.scheduleId, to),
    bellTimes(db, cls.scheduleId, from),
  ]);
  if (!moving) throw new NotFoundError('That lesson is no longer there. Reload and try again.');
  const settle = (lesson: typeof moving, cell: Cell, times: typeof newTimes) => ({
    ...lesson,
    ...times,
    dayOfWeek: cell.day,
    periodNumber: cell.period,
    legacyClash: false,
  });
  await Promise.all([
    db
      .insert(DRAFT)
      .values([settle(moving, to, newTimes), ...(swapped ? [settle(swapped, from, oldTimes)] : [])])
      .execute(),
    assertNoNewClashes(db, DRAFT, [classId]),
  ]);
}

export async function removeLesson(db: TenantDb, classId: string, cell: Cell, actor: TimetableActor): Promise<void> {
  const { draftReady } = await startEdit(db, classId, actor);
  await draftReady;
  const [removed] = await Promise.all([
    db.delete(DRAFT).where(inCell(classId, cell)).returning({ id: DRAFT.id }).execute(),
    clearResolvedClashes(db, DRAFT),
  ]);
  if (removed.length === 0) throw new NotFoundError('That lesson is no longer there. Reload and try again.');
}

async function closeDraft(db: TenantDb): Promise<void> {
  const closed = await db.delete(timetableDrafts).returning({ id: timetableDrafts.id });
  if (closed.length === 0) throw new ConflictError('There are no unpublished changes. Someone may have published them already.');
  await db.delete(DRAFT);
}

/** Makes the draft the live timetable, for all classes at once. */
export async function publishDraft(db: TenantDb): Promise<void> {
  await lockTimetable(db);
  if ((await currentTable(db)) === DRAFT) {
    await deferClashRules(db);
    await db.delete(LIVE);
    await db.execute(sql`INSERT INTO ${LIVE} (${SLOT_COLUMNS}) SELECT ${SLOT_COLUMNS} FROM ${DRAFT}`);
  }
  await closeDraft(db);
}

export async function discardDraft(db: TenantDb): Promise<void> {
  await lockTimetable(db);
  await closeDraft(db);
}
