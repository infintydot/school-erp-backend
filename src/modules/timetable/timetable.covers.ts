import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import {
  lessonCovers,
  staffAttendance,
  staffLeaveRequests,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import type { TimetableActor } from './timetable.access.js';
import { lockTimetable } from './timetable.draft.js';

/**
 * A cover is another teacher taking one lesson on one date. It counts only while the lesson's own
 * teacher is away, so withdrawing the leave or changing the timetable undoes it without any cleanup.
 */

export type AwayReason = 'leave' | 'absent' | 'half_day';

export interface CoverCandidate {
  staffId: string;
  name: string;
  teachesSubject: boolean;
  teachesClass: boolean;
  lessonsThatDay: number;
  coversThisMonth: number;
}

export interface CoverLesson {
  classId: string;
  className: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectName: string;
  roomNumber: string | null;
  /** The class's first period that day, so whoever covers it takes attendance. */
  takesAttendance: boolean;
  /** `problem` explains why the chosen teacher can no longer take the lesson. */
  cover: { staffId: string; name: string; problem: string | null } | null;
  /** Free teachers, best choice first. */
  candidates: CoverCandidate[];
}

export interface CoverBoard {
  date: string;
  /** The school's own date. Earlier days can be viewed but not changed. */
  today: string;
  teachers: Array<{ staffId: string; name: string; reason: AwayReason; lessons: CoverLesson[] }>;
  /** Days in the next two weeks with lessons that still need a teacher. */
  needsCover: Array<{ date: string; count: number }>;
}

export interface CoverTarget {
  date: string;
  classId: string;
  periodNumber: number;
}

/** Why this person is away on the date, or 'here'. HR's attendance for the day wins over approved leave. */
function awayReason(staffId: PgColumn | SQL, date: SQL | string | PgColumn): SQL<AwayReason | 'here'> {
  return sql<AwayReason | 'here'>`COALESCE(
    (SELECT CASE ${staffAttendance.status}
        WHEN 'absent' THEN 'absent' WHEN 'on_leave' THEN 'leave' WHEN 'half_day' THEN 'half_day' ELSE 'here' END
      FROM ${staffAttendance}
      WHERE ${staffAttendance.staffId} = ${staffId} AND ${staffAttendance.attendanceDate} = ${date}::date),
    CASE WHEN EXISTS (SELECT 1 FROM ${staffLeaveRequests}
      WHERE ${staffLeaveRequests.staffId} = ${staffId} AND ${staffLeaveRequests.status} = 'approved'
        AND ${date}::date BETWEEN ${staffLeaveRequests.startDate} AND ${staffLeaveRequests.endDate})
      THEN 'leave' ELSE 'here' END)`;
}

/** Join condition from a lesson to its cover on a date, only while the lesson's teacher is away. */
export function coverOf(
  lesson: { classId: PgColumn; periodNumber: PgColumn; staffId: PgColumn },
  date: string,
): SQL {
  return and(
    eq(lessonCovers.coverDate, date),
    eq(lessonCovers.classId, lesson.classId),
    eq(lessonCovers.periodNumber, lesson.periodNumber),
    eq(lessonCovers.absentStaffId, lesson.staffId),
    sql`${awayReason(lesson.staffId, date)} <> 'here'`,
  )!;
}

export interface DayLesson {
  classId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  roomNumber: string | null;
  staffId: string;
  teacherName: string;
  reason: AwayReason | 'here';
  coverStaffId: string | null;
  coverName: string | null;
}

export interface DayTeacher {
  staffId: string;
  name: string;
  available: boolean;
  subjectIds: string[];
  classIds: string[];
  coversThisMonth: number;
}

/** Who really teaches the lesson that day. */
const takenBy = (lesson: DayLesson) => (lesson.reason !== 'here' && lesson.coverStaffId) || lesson.staffId;

function busyWith(staffId: string, lesson: DayLesson, day: DayLesson[]): DayLesson | undefined {
  return day.find(
    (other) =>
      other !== lesson &&
      // Their own lesson keeps a teacher busy even if someone else was asked to cover it.
      (takenBy(other) === staffId || other.staffId === staffId) &&
      other.startTime < lesson.endTime &&
      lesson.startTime < other.endTime,
  );
}

/** Free teachers for a lesson: same subject first, then those who know the class, then the lightest load. */
export function suggestCovers(lesson: DayLesson, day: DayLesson[], teachers: DayTeacher[]): CoverCandidate[] {
  return teachers
    .filter((t) => t.available && t.staffId !== lesson.staffId && !busyWith(t.staffId, lesson, day))
    .map((t) => ({
      staffId: t.staffId,
      name: t.name,
      teachesSubject: t.subjectIds.includes(lesson.subjectId),
      teachesClass: t.classIds.includes(lesson.classId),
      lessonsThatDay: day.filter((other) => other !== lesson && takenBy(other) === t.staffId).length,
      coversThisMonth: t.coversThisMonth,
    }))
    .sort(
      (a, b) =>
        Number(b.teachesSubject) - Number(a.teachesSubject) ||
        Number(b.teachesClass) - Number(a.teachesClass) ||
        a.lessonsThatDay - b.lessonsThatDay ||
        a.coversThisMonth - b.coversThisMonth ||
        a.name.localeCompare(b.name),
    );
}

/** Why the chosen teacher can no longer take the lesson, or null. */
export function coverProblem(lesson: DayLesson, day: DayLesson[], teachers: DayTeacher[]): string | null {
  const teacher = teachers.find((t) => t.staffId === lesson.coverStaffId);
  if (!teacher?.available) return `${lesson.coverName} is not available that day`;
  const other = busyWith(teacher.staffId, lesson, day);
  return other ? `${teacher.name} has ${other.className} at this time` : null;
}

async function loadDay(db: TenantDb, date: string): Promise<{ lessons: DayLesson[]; teachers: DayTeacher[] }> {
  const lessonsQuery = db.execute<DayLesson & Record<string, unknown>>(sql`
    SELECT s.class_id AS "classId", c.grade_name || '-' || c.section AS "className",
      s.subject_id AS "subjectId", sub.name AS "subjectName", s.period_number AS "periodNumber",
      s.start_time AS "startTime", s.end_time AS "endTime", s.room_number AS "roomNumber",
      s.staff_id AS "staffId", t.full_name AS "teacherName",
      ${awayReason(sql`s.staff_id`, date)} AS "reason",
      cv.cover_staff_id AS "coverStaffId", ct.full_name AS "coverName"
    FROM timetable_slots s
    JOIN academic_years y ON y.id = s.academic_year_id
      AND (y.is_current OR ${date}::date BETWEEN y.start_date AND y.end_date)
    JOIN classes c ON c.id = s.class_id
    JOIN subjects sub ON sub.id = s.subject_id
    JOIN staff_profiles t ON t.id = s.staff_id
    LEFT JOIN lesson_covers cv ON cv.cover_date = ${date}::date AND cv.class_id = s.class_id
      AND cv.period_number = s.period_number AND cv.absent_staff_id = s.staff_id
    LEFT JOIN staff_profiles ct ON ct.id = cv.cover_staff_id
    WHERE s.day_of_week = EXTRACT(ISODOW FROM ${date}::date)
    ORDER BY s.start_time, c.display_order, c.grade_name, c.section`);
  const teachersQuery = db.execute<DayTeacher & Record<string, unknown>>(sql`
    SELECT t.id AS "staffId", t.full_name AS "name",
      (t.is_active AND ${awayReason(sql`t.id`, date)} = 'here') AS "available",
      COALESCE(array_agg(DISTINCT a.subject_id::text) FILTER (WHERE a.id IS NOT NULL), '{}') AS "subjectIds",
      COALESCE(array_agg(DISTINCT a.class_id::text) FILTER (WHERE a.id IS NOT NULL), '{}')
        || ARRAY(SELECT c.id::text FROM classes c WHERE c.class_teacher_staff_id = t.id) AS "classIds",
      (SELECT count(*)::int FROM lesson_covers cv
        WHERE cv.cover_staff_id = t.id
          AND date_trunc('month', cv.cover_date) = date_trunc('month', ${date}::date)
          AND ${awayReason(sql`cv.absent_staff_id`, sql`cv.cover_date`)} <> 'here') AS "coversThisMonth"
    FROM staff_profiles t
    LEFT JOIN subject_teacher_assignments a ON a.staff_id = t.id
    WHERE t.primary_role IN ('CLASS_TEACHER', 'SUBJECT_TEACHER') OR a.id IS NOT NULL
    GROUP BY t.id, t.full_name, t.is_active`);
  const [{ rows: lessons }, { rows: teachers }] = await Promise.all([lessonsQuery, teachersQuery]);
  return { lessons, teachers };
}

/** Half days are left out: only the office knows which periods such a teacher misses. */
async function loadNeedsCover(db: TenantDb, today: string): Promise<CoverBoard['needsCover']> {
  const { rows } = await db.execute<{ date: string; count: number }>(sql`
    SELECT d.day::text AS date, count(*)::int AS count
    FROM (SELECT generate_series(${today}::date, ${today}::date + 13, interval '1 day')::date AS day) d
    JOIN timetable_slots s ON s.day_of_week = EXTRACT(ISODOW FROM d.day)
    JOIN academic_years y ON y.id = s.academic_year_id
      AND (y.is_current OR d.day BETWEEN y.start_date AND y.end_date)
    WHERE ${awayReason(sql`s.staff_id`, sql`d.day`)} IN ('leave', 'absent')
      AND NOT EXISTS (SELECT 1 FROM school_holidays h WHERE h.holiday_date = d.day)
      AND NOT EXISTS (SELECT 1 FROM lesson_covers cv WHERE cv.cover_date = d.day AND cv.class_id = s.class_id
        AND cv.period_number = s.period_number AND cv.absent_staff_id = s.staff_id)
    GROUP BY d.day ORDER BY d.day`);
  return rows;
}

export async function loadCoverBoard(db: TenantDb, date: string, today: string): Promise<CoverBoard> {
  const [{ lessons, teachers }, needsCover] = await Promise.all([loadDay(db, date), loadNeedsCover(db, today)]);
  const firstPeriods = new Map<string, number>();
  for (const { classId, periodNumber } of lessons) {
    firstPeriods.set(classId, Math.min(periodNumber, firstPeriods.get(classId) ?? periodNumber));
  }
  const away = new Map<string, CoverBoard['teachers'][number]>();
  for (const lesson of lessons) {
    if (lesson.reason === 'here') continue;
    const teacher = away.get(lesson.staffId) ?? {
      staffId: lesson.staffId,
      name: lesson.teacherName,
      reason: lesson.reason,
      lessons: [],
    };
    away.set(lesson.staffId, teacher);
    teacher.lessons.push({
      classId: lesson.classId,
      className: lesson.className,
      periodNumber: lesson.periodNumber,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
      subjectName: lesson.subjectName,
      roomNumber: lesson.roomNumber,
      takesAttendance: firstPeriods.get(lesson.classId) === lesson.periodNumber,
      cover: lesson.coverStaffId
        ? {
            staffId: lesson.coverStaffId,
            name: lesson.coverName!,
            problem: coverProblem(lesson, lessons, teachers),
          }
        : null,
      candidates: suggestCovers(lesson, lessons, teachers),
    });
  }
  return {
    date,
    today,
    teachers: [...away.values()].sort((a, b) => a.name.localeCompare(b.name)),
    needsCover,
  };
}

function assertNotPast(date: string, today: string): void {
  if (date < today) throw new BadRequestError('Covers for past days cannot be changed');
}

export async function assignCover(
  db: TenantDb,
  target: CoverTarget,
  staffId: string,
  today: string,
  actor: TimetableActor,
): Promise<void> {
  assertNotPast(target.date, today);
  // Two people assigning at the same moment must not give one teacher two lessons at once.
  await lockTimetable(db);
  const { lessons, teachers } = await loadDay(db, target.date);
  const lesson = lessons.find((l) => l.classId === target.classId && l.periodNumber === target.periodNumber);
  if (!lesson) throw new NotFoundError('That lesson is no longer in the timetable. Reload and try again.');
  if (lesson.reason === 'here') {
    throw new ConflictError(`${lesson.teacherName} is not away that day, so the lesson needs no cover`);
  }
  const chosen = teachers.find((t) => t.staffId === staffId);
  if (!chosen || staffId === lesson.staffId) throw new BadRequestError('Choose another teacher for this lesson');
  if (!suggestCovers(lesson, lessons, teachers).some((c) => c.staffId === staffId)) {
    const other = busyWith(staffId, lesson, lessons);
    throw new ConflictError(
      chosen.available && other
        ? `${chosen.name} has ${other.className} at this time`
        : `${chosen.name} is not available that day`,
    );
  }
  const values = { absentStaffId: lesson.staffId, coverStaffId: staffId, assignedByAuthUserId: actor.userId };
  await db
    .insert(lessonCovers)
    .values({ coverDate: target.date, classId: target.classId, periodNumber: target.periodNumber, ...values })
    .onConflictDoUpdate({
      target: [lessonCovers.coverDate, lessonCovers.classId, lessonCovers.periodNumber],
      set: values,
    });
}

export async function removeCover(db: TenantDb, target: CoverTarget, today: string): Promise<void> {
  assertNotPast(target.date, today);
  await db
    .delete(lessonCovers)
    .where(
      and(
        eq(lessonCovers.coverDate, target.date),
        eq(lessonCovers.classId, target.classId),
        eq(lessonCovers.periodNumber, target.periodNumber),
      ),
    );
}

export interface UpcomingCover {
  date: string;
  className: string;
  subjectName: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  roomNumber: string | null;
  coverFor: string;
}

/** Lessons this teacher covers in the two weeks after the date. */
export async function loadUpcomingCovers(db: TenantDb, userId: string, after: string): Promise<UpcomingCover[]> {
  const { rows } = await db.execute<UpcomingCover & Record<string, unknown>>(sql`
    SELECT cv.cover_date::text AS date, c.grade_name || '-' || c.section AS "className", sub.name AS "subjectName",
      s.period_number AS "periodNumber", s.start_time AS "startTime", s.end_time AS "endTime",
      s.room_number AS "roomNumber", t.full_name AS "coverFor"
    FROM lesson_covers cv
    JOIN staff_profiles me ON me.id = cv.cover_staff_id AND me.auth_user_id = ${userId} AND me.is_active
    JOIN timetable_slots s ON s.class_id = cv.class_id AND s.period_number = cv.period_number
      AND s.staff_id = cv.absent_staff_id AND s.day_of_week = EXTRACT(ISODOW FROM cv.cover_date)
    JOIN classes c ON c.id = s.class_id
    JOIN subjects sub ON sub.id = s.subject_id
    JOIN staff_profiles t ON t.id = cv.absent_staff_id
    WHERE cv.cover_date > ${after}::date AND cv.cover_date <= ${after}::date + 14
      AND ${awayReason(sql`cv.absent_staff_id`, sql`cv.cover_date`)} <> 'here'
    ORDER BY cv.cover_date, s.start_time`);
  return rows;
}
