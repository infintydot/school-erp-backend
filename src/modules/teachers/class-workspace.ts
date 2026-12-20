import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  attendanceRecords,
  classes,
  lessonCovers,
  staffProfiles,
  students,
  subjects,
  subjectTeacherAssignments,
  timetableSlots,
} from '../../db/schemas/tenant.schema.js';
import type { Role } from '../../auth/roles.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { coverOf, loadUpcomingCovers, type UpcomingCover } from '../timetable/timetable.covers.js';
import { isClassTeacherOf, isSubjectTeacherOf, teachesClass, type TeachersActor } from './teaching-access.js';

export interface TeachingClass {
  classId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  studentCount: number;
}

export interface TodayPeriod {
  classId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  roomNumber: string | null;
  /** This period is the class's first today, so this teacher takes attendance. */
  takesAttendance: boolean;
  attendanceMarked: boolean;
  /** Set when this teacher covers the lesson: the name of the teacher who is away. */
  coverFor: string | null;
  /** Set on the teacher's own lesson while someone else covers it. */
  coveredBy: string | null;
}

export interface TeachingDay {
  date: string;
  classes: TeachingClass[];
  today: TodayPeriod[];
  /** Lessons this teacher covers on the following days. */
  upcomingCovers: UpcomingCover[];
}

export interface AttendanceTaker {
  userId: string | null;
  name: string;
  subjectName: string;
  periodNumber: number;
  startTime: string;
  /** The teacher who is away, when the taker covers this lesson. */
  coverFor: string | null;
}

export interface AttendanceSheet {
  classId: string;
  className: string;
  date: string;
  /** Teacher of the first period that day, or whoever covers it. Null when the timetable has no periods for it. */
  taker: AttendanceTaker | null;
  canMark: boolean;
  /** The viewer may mark only as the class teacher standing in for the first-period teacher. */
  isBackup: boolean;
  marked: boolean;
  students: Array<{ studentId: string; fullName: string; rollNumber: string | null; status: string | null }>;
}

/** The teacher covering a lesson, next to its own teacher in `staffProfiles`. */
const coverStaff = alias(staffProfiles, 'cover_staff');

const classLabel = (row: { gradeName: string; section: string }) => `${row.gradeName}-${row.section}`;

/** Timetable day for a YYYY-MM-DD date: 1 = Monday .. 7 = Sunday. */
export function dayOfWeekOf(date: string): number {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new BadRequestError('Choose a valid date');
  }
  return parsed.getUTCDay() || 7;
}

/**
 * The first-period teacher takes attendance. The class teacher may always stand in, for days
 * when that teacher is away or the timetable is empty.
 */
export function attendanceRight(input: {
  userId: string;
  takerUserId: string | null;
  isClassTeacher: boolean;
}): { canMark: boolean; isBackup: boolean } {
  if (input.takerUserId === input.userId) return { canMark: true, isBackup: false };
  return { canMark: input.isClassTeacher, isBackup: input.isClassTeacher };
}

async function firstPeriod(db: TenantDb, classId: string, date: string): Promise<AttendanceTaker | null> {
  const [slot] = await db
    .select({
      userId: staffProfiles.authUserId,
      name: staffProfiles.fullName,
      coverUserId: coverStaff.authUserId,
      coverName: coverStaff.fullName,
      subjectName: subjects.name,
      periodNumber: timetableSlots.periodNumber,
      startTime: timetableSlots.startTime,
    })
    .from(timetableSlots)
    .innerJoin(staffProfiles, eq(staffProfiles.id, timetableSlots.staffId))
    .innerJoin(subjects, eq(subjects.id, timetableSlots.subjectId))
    .leftJoin(lessonCovers, coverOf(timetableSlots, date))
    .leftJoin(coverStaff, eq(coverStaff.id, lessonCovers.coverStaffId))
    .where(and(eq(timetableSlots.classId, classId), eq(timetableSlots.dayOfWeek, dayOfWeekOf(date))))
    .orderBy(asc(timetableSlots.periodNumber))
    .limit(1);
  if (!slot) return null;
  const { coverUserId, coverName, ...own } = slot;
  return coverName
    ? { ...own, userId: coverUserId, name: coverName, coverFor: own.name }
    : { ...own, coverFor: null };
}

async function attendanceAccess(db: TenantDb, actor: TeachersActor, classId: string, date: string) {
  const classQuery = db
    .select({
      gradeName: classes.gradeName,
      section: classes.section,
      isClassTeacher: sql<boolean>`${isClassTeacherOf(db, actor.userId, classId)}`,
      teaches: sql<boolean>`${teachesClass(db, actor.userId, classId)}`,
    })
    .from(classes)
    .where(eq(classes.id, classId))
    .limit(1);
  const [[cls], taker] = await Promise.all([classQuery, firstPeriod(db, classId, date)]);
  if (!cls) throw new NotFoundError('Class not found');
  const right = attendanceRight({
    userId: actor.userId,
    takerUserId: taker?.userId ?? null,
    isClassTeacher: cls.isClassTeacher,
  });
  return { className: classLabel(cls), taker, teaches: cls.teaches, ...right };
}

/** Checks who is marking, the date, and that every student is in this class. */
export async function assertCanMarkAttendance(
  db: TenantDb,
  actor: TeachersActor,
  input: { classId: string; attendanceDate: string; studentIds: string[]; today: string },
): Promise<void> {
  const ids = [...new Set(input.studentIds)];
  const [access, found] = await Promise.all([
    attendanceAccess(db, actor, input.classId, input.attendanceDate),
    db
      .select({ id: students.id })
      .from(students)
      .where(and(inArray(students.id, ids), eq(students.classId, input.classId))),
  ]);
  if (!access.canMark) {
    throw new ForbiddenError(
      access.taker
        ? `${access.taker.name} has the first period for ${access.className} that day and takes attendance`
        : `Only the class teacher can take attendance for ${access.className} on a day without a timetable`,
    );
  }
  if (input.attendanceDate > input.today) throw new BadRequestError('Attendance cannot be marked for a future date');
  if (found.length !== ids.length) throw new BadRequestError('Some students are not in this class. Reload and try again.');
}

export async function loadAttendanceSheet(
  db: TenantDb,
  actor: TeachersActor,
  classId: string,
  date: string,
): Promise<AttendanceSheet> {
  const rowsQuery = db
    .select({
      studentId: students.id,
      fullName: students.fullName,
      rollNumber: students.rollNumber,
      status: attendanceRecords.status,
    })
    .from(students)
    .leftJoin(
      attendanceRecords,
      and(eq(attendanceRecords.studentId, students.id), eq(attendanceRecords.attendanceDate, date)),
    )
    .where(and(eq(students.classId, classId), eq(students.status, 'active')))
    .orderBy(asc(students.rollNumber), asc(students.fullName));
  const [{ className, taker, teaches, canMark, isBackup }, rows] = await Promise.all([
    attendanceAccess(db, actor, classId, date),
    rowsQuery,
  ]);
  if (!canMark && !teaches) {
    throw new ForbiddenError('You can only see attendance for classes you teach');
  }
  return {
    classId,
    className,
    date,
    taker,
    canMark,
    isBackup,
    marked: rows.some((r) => r.status !== null),
    students: rows,
  };
}

/** The teacher's own class and subject pairs, and their periods for the day. */
export async function loadTeachingDay(db: TenantDb, actor: TeachersActor, date: string): Promise<TeachingDay> {
  const assignedQuery = db
    .select({
      classId: classes.id,
      gradeName: classes.gradeName,
      section: classes.section,
      subjectId: subjects.id,
      subjectName: subjects.name,
      studentCount: sql<number>`(SELECT count(*)::int FROM ${students}
        WHERE ${students.classId} = ${classes.id} AND ${students.status} = 'active')`,
    })
    .from(subjectTeacherAssignments)
    .innerJoin(classes, eq(classes.id, subjectTeacherAssignments.classId))
    .innerJoin(subjects, eq(subjects.id, subjectTeacherAssignments.subjectId))
    .innerJoin(staffProfiles, eq(staffProfiles.id, subjectTeacherAssignments.staffId))
    .where(and(eq(staffProfiles.authUserId, actor.userId), eq(staffProfiles.isActive, true)))
    .orderBy(asc(classes.displayOrder), asc(classes.gradeName), asc(classes.section), asc(subjects.name));

  const day = dayOfWeekOf(date);
  const periodsQuery = db
    .select({
      classId: classes.id,
      gradeName: classes.gradeName,
      section: classes.section,
      subjectId: subjects.id,
      subjectName: subjects.name,
      periodNumber: timetableSlots.periodNumber,
      startTime: timetableSlots.startTime,
      endTime: timetableSlots.endTime,
      roomNumber: timetableSlots.roomNumber,
      teacherName: staffProfiles.fullName,
      coverName: coverStaff.fullName,
      isCover: sql<boolean>`COALESCE(${coverStaff.authUserId} = ${actor.userId}, false)`,
    })
    .from(timetableSlots)
    .innerJoin(classes, eq(classes.id, timetableSlots.classId))
    .innerJoin(subjects, eq(subjects.id, timetableSlots.subjectId))
    .innerJoin(staffProfiles, eq(staffProfiles.id, timetableSlots.staffId))
    .leftJoin(lessonCovers, coverOf(timetableSlots, date))
    .leftJoin(coverStaff, eq(coverStaff.id, lessonCovers.coverStaffId))
    .where(
      and(
        eq(timetableSlots.dayOfWeek, day),
        or(
          and(eq(staffProfiles.authUserId, actor.userId), eq(staffProfiles.isActive, true)),
          and(eq(coverStaff.authUserId, actor.userId), eq(coverStaff.isActive, true)),
        ),
      ),
    )
    .orderBy(asc(timetableSlots.startTime), asc(timetableSlots.periodNumber));
  const [assigned, periods, upcomingCovers] = await Promise.all([
    assignedQuery,
    periodsQuery,
    loadUpcomingCovers(db, actor.userId, date),
  ]);

  const classIds = [...new Set(periods.map((p) => p.classId))];
  const firstPeriods = new Map<string, number>();
  const markedClasses = new Set<string>();
  if (classIds.length > 0) {
    const firstQuery = db
      .select({ classId: timetableSlots.classId, first: sql<number>`min(${timetableSlots.periodNumber})::int` })
      .from(timetableSlots)
      .where(and(inArray(timetableSlots.classId, classIds), eq(timetableSlots.dayOfWeek, day)))
      .groupBy(timetableSlots.classId);
    const markedQuery = db
      .selectDistinct({ classId: attendanceRecords.classId })
      .from(attendanceRecords)
      .where(and(inArray(attendanceRecords.classId, classIds), eq(attendanceRecords.attendanceDate, date)));
    const [firstRows, markedRows] = await Promise.all([firstQuery, markedQuery]);
    for (const row of firstRows) firstPeriods.set(row.classId, row.first);
    for (const row of markedRows) markedClasses.add(row.classId);
  }

  return {
    date,
    classes: assigned.map(({ gradeName, section, ...row }) => ({ ...row, className: classLabel({ gradeName, section }) })),
    today: periods.map(({ gradeName, section, teacherName, coverName, isCover, ...row }) => ({
      ...row,
      className: classLabel({ gradeName, section }),
      takesAttendance: firstPeriods.get(row.classId) === row.periodNumber && (isCover || !coverName),
      attendanceMarked: markedClasses.has(row.classId),
      coverFor: isCover ? teacherName : null,
      coveredBy: isCover ? null : coverName,
    })),
    upcomingCovers,
  };
}

/** Names and roll numbers for one class, only for the teacher of that subject in it. */
export async function loadTeachingRoster(db: TenantDb, actor: TeachersActor, classId: string, subjectId: string) {
  const [pair] = await db
    .select({ gradeName: classes.gradeName, section: classes.section, subjectName: subjects.name })
    .from(classes)
    .innerJoin(subjects, eq(subjects.id, subjectId))
    .where(and(eq(classes.id, classId), isSubjectTeacherOf(db, actor.userId, classId, subjectId)))
    .limit(1);
  if (!pair) throw new ForbiddenError('You do not teach this subject in that class');
  const rows = await db
    .select({ studentId: students.id, fullName: students.fullName, rollNumber: students.rollNumber })
    .from(students)
    .where(and(eq(students.classId, classId), eq(students.status, 'active')))
    .orderBy(asc(students.rollNumber), asc(students.fullName));
  return { classId, className: classLabel(pair), subjectId, subjectName: pair.subjectName, students: rows };
}

/** Roles that never widen access to the whole school, e.g. a teacher who is also a parent here. */
const OWN_CLASS_ROLES: ReadonlySet<Role> = new Set<Role>([
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
  'PARENT',
  'VAN_DRIVER',
]);

/** Teachers without a school-wide job see only students of classes they teach. */
export function seesOnlyOwnStudents(actor: TeachersActor): boolean {
  return (
    (actor.departmentPermissions ?? []).length === 0 &&
    actor.effectiveRoles.every((role) => OWN_CLASS_ROLES.has(role))
  );
}

/** SQL condition for `students`: the user teaches the student's class, or is its class teacher. */
export function inOwnClasses(db: TenantDb, userId: string): SQL {
  return teachesClass(db, userId, students.classId);
}
