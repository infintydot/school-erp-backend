import { and, eq, gt, inArray, lt, ne, not, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { classes, staffProfiles, timetableDraftSlots, timetableSlots } from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { ConflictError } from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';

export const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface ClashSide {
  classId: string;
  className: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
}

export interface TimetableClash {
  kind: 'class' | 'teacher' | 'room';
  /** The class, teacher or room that is double-booked. */
  name: string;
  dayOfWeek: number;
  first: ClashSide;
  second: ClashSide;
}

/** The live and the draft timetable have the same columns, so every rule works on either. */
export type SlotTable = typeof timetableSlots;
export const LIVE: SlotTable = timetableSlots;
export const DRAFT = timetableDraftSlots as unknown as SlotTable;

const classA = alias(classes, 'class_a');
const classB = alias(classes, 'class_b');

/** Pairs of slots that use the same class, teacher or room at overlapping times. */
async function findClashes(
  db: TenantDb,
  table: SlotTable,
  filter: (first: SlotTable, second: SlotTable) => SQL | undefined,
  limit: number,
): Promise<TimetableClash[]> {
  const a = alias(table, 'slot_a') as unknown as SlotTable;
  const b = alias(table, 'slot_b') as unknown as SlotTable;
  const rows = await db
    .select({
      sameTeacher: sql<boolean>`${a.staffId} = ${b.staffId}`,
      teacher: staffProfiles.fullName,
      room: a.roomNumber,
      dayOfWeek: a.dayOfWeek,
      aClassId: a.classId,
      aGrade: classA.gradeName,
      aSection: classA.section,
      aPeriod: a.periodNumber,
      aStart: a.startTime,
      aEnd: a.endTime,
      bClassId: b.classId,
      bGrade: classB.gradeName,
      bSection: classB.section,
      bPeriod: b.periodNumber,
      bStart: b.startTime,
      bEnd: b.endTime,
    })
    .from(a)
    .innerJoin(
      b,
      and(
        ne(a.id, b.id),
        eq(a.academicYearId, b.academicYearId),
        eq(a.dayOfWeek, b.dayOfWeek),
        lt(a.startTime, b.endTime),
        gt(a.endTime, b.startTime),
        or(eq(a.classId, b.classId), eq(a.staffId, b.staffId), eq(a.roomNumber, b.roomNumber)),
      ),
    )
    .innerJoin(classA, eq(classA.id, a.classId))
    .innerJoin(classB, eq(classB.id, b.classId))
    .innerJoin(staffProfiles, eq(staffProfiles.id, a.staffId))
    .where(filter(a, b))
    .orderBy(a.dayOfWeek, a.startTime, classA.gradeName, classA.section)
    .limit(limit);
  return rows.map((r) => ({
    ...(r.aClassId === r.bClassId
      ? { kind: 'class' as const, name: `${r.aGrade}-${r.aSection}` }
      : r.sameTeacher
        ? { kind: 'teacher' as const, name: r.teacher }
        : { kind: 'room' as const, name: r.room ?? '' }),
    dayOfWeek: r.dayOfWeek,
    first: {
      classId: r.aClassId,
      className: `${r.aGrade}-${r.aSection}`,
      periodNumber: r.aPeriod,
      startTime: r.aStart,
      endTime: r.aEnd,
    },
    second: {
      classId: r.bClassId,
      className: `${r.bGrade}-${r.bSection}`,
      periodNumber: r.bPeriod,
      startTime: r.bStart,
      endTime: r.bEnd,
    },
  }));
}

/** Every clash in the timetable, each pair once. */
export function listClashes(db: TenantDb, table: SlotTable): Promise<TimetableClash[]> {
  return findClashes(db, table, (a, b) => lt(a.id, b.id), 200);
}

/** Call before changing slots, so the database compares the finished timetable and not each row in turn. */
export async function deferClashRules(db: TenantDb): Promise<void> {
  await db.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
}

/**
 * Call after changing slots of these classes. Names the clash for the user; the database constraints
 * still catch two people saving at the same moment. Clashes from before the rules existed stay until fixed.
 */
export async function assertNoNewClashes(db: TenantDb, table: SlotTable, classIds: string[]): Promise<void> {
  if (classIds.length === 0) return;
  // Cleaning up at the same time is safe: a clash throws, which undoes it.
  const [[clash]] = await Promise.all([
    findClashes(
      db,
      table,
      (a, b) => and(inArray(a.classId, classIds), not(and(a.legacyClash, b.legacyClash)!)),
      1,
    ),
    clearResolvedClashes(db, table),
  ]);
  if (clash) {
    const { kind, name, dayOfWeek, first, second } = clash;
    const booked =
      kind === 'class' ? 'having another lesson' : `${kind === 'teacher' ? 'teaching' : 'used by'} ${second.className}`;
    throw new ConflictError(
      `${name} is already ${booked} on ${DAY_NAMES[dayOfWeek]}, ` +
        `${second.startTime} to ${second.endTime} (period ${second.periodNumber}). ` +
        `It overlaps ${first.className} period ${first.periodNumber}.`,
    );
  }
}

/** Puts slots back under the database rules once their old clash is gone. */
export async function clearResolvedClashes(db: TenantDb, table: SlotTable): Promise<void> {
  await db.execute(sql`
    UPDATE ${table} s SET legacy_clash = FALSE
    WHERE s.legacy_clash
      AND s.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND s.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND s.end_time > s.start_time
      AND NOT EXISTS (
        SELECT 1 FROM ${table} o
        WHERE o.id <> s.id
          AND o.academic_year_id = s.academic_year_id
          AND o.day_of_week = s.day_of_week
          AND o.start_time < s.end_time
          AND s.start_time < o.end_time
          AND (o.class_id = s.class_id OR o.staff_id = s.staff_id OR o.room_number = s.room_number)
      )`);
}

/** Two people saved clashing slots at the same moment, and the database refused the second one. */
export function rethrowClash(err: unknown): never {
  // 40P01: both saves were waiting for each other, and the database stopped one of them.
  if (['23P01', '40P01'].includes(pgErrorCode(err) ?? '')) {
    throw new ConflictError('Someone else just booked that class, teacher or room for this time. Reload and try again.');
  }
  throw err;
}
