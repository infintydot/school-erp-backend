import { and, asc, eq, exists, not, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  academicYears,
  attendanceRecords,
  classes,
  lessonCovers,
  staffProfiles,
  students,
  subjects,
  timetableSlots,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { coverOf } from '../timetable/timetable.covers.js';
import { dayOfWeekOf } from './class-workspace.js';

export interface ClassRegister {
  classId: string;
  gradeName: string;
  section: string;
  /** Attendance has been taken for this class today. */
  marked: boolean;
  /** Includes students who came late. */
  present: number;
  absent: number;
  /** Who takes attendance: the first-period teacher or their cover. Null on a day without lessons. */
  taker: { name: string; phone: string | null; subjectName: string } | null;
  /** Students who are not simply present. */
  away: Array<{ studentId: string; fullName: string; status: string }>;
}

export interface ClassRegisters {
  date: string;
  classes: ClassRegister[];
}

interface ClassRow {
  classId: string;
  gradeName: string;
  section: string;
}
interface RecordRow {
  classId: string;
  studentId: string;
  fullName: string;
  status: string;
}
interface FirstPeriodRow {
  classId: string;
  name: string;
  phone: string | null;
  coverName: string | null;
  coverPhone: string | null;
  subjectName: string;
}

export function buildRegisters(
  classRows: readonly ClassRow[],
  records: readonly RecordRow[],
  firstPeriods: readonly FirstPeriodRow[],
): ClassRegister[] {
  const recordsByClass = new Map<string, RecordRow[]>();
  for (const record of records) {
    const list = recordsByClass.get(record.classId);
    if (list) list.push(record);
    else recordsByClass.set(record.classId, [record]);
  }
  const firstByClass = new Map(firstPeriods.map((row) => [row.classId, row]));
  return classRows.map(({ classId, gradeName, section }) => {
    const own = recordsByClass.get(classId) ?? [];
    const present = own.filter((r) => r.status === 'present' || r.status === 'late').length;
    const first = firstByClass.get(classId);
    return {
      classId,
      gradeName,
      section,
      marked: own.length > 0,
      present,
      absent: own.length - present,
      taker: first
        ? {
            name: first.coverName ?? first.name,
            phone: first.coverName ? first.coverPhone : first.phone,
            subjectName: first.subjectName,
          }
        : null,
      away: own
        .filter((r) => r.status !== 'present')
        .map(({ studentId, fullName, status }) => ({ studentId, fullName, status })),
    };
  });
}

/** Classes of the current academic year, or every class when no year is marked as current. */
export async function loadClassRegisters(db: TenantDb, date: string): Promise<ClassRegisters> {
  const coverStaff = alias(staffProfiles, 'cover_staff');
  const currentYear = db.select({ one: sql`1` }).from(academicYears).where(eq(academicYears.isCurrent, true));
  const [classRows, records, firstPeriods] = await Promise.all([
    db
      .select({ classId: classes.id, gradeName: classes.gradeName, section: classes.section })
      .from(classes)
      .innerJoin(academicYears, eq(academicYears.id, classes.academicYearId))
      .where(or(eq(academicYears.isCurrent, true), not(exists(currentYear))))
      .orderBy(asc(classes.displayOrder), asc(classes.gradeName), asc(classes.section)),
    db
      .select({
        classId: attendanceRecords.classId,
        studentId: students.id,
        fullName: students.fullName,
        status: attendanceRecords.status,
      })
      .from(attendanceRecords)
      .innerJoin(students, eq(students.id, attendanceRecords.studentId))
      .where(and(eq(attendanceRecords.attendanceDate, date), eq(students.status, 'active')))
      .orderBy(asc(students.rollNumber), asc(students.fullName)),
    db
      .selectDistinctOn([timetableSlots.classId], {
        classId: timetableSlots.classId,
        name: staffProfiles.fullName,
        phone: staffProfiles.phone,
        coverName: coverStaff.fullName,
        coverPhone: coverStaff.phone,
        subjectName: subjects.name,
      })
      .from(timetableSlots)
      .innerJoin(staffProfiles, eq(staffProfiles.id, timetableSlots.staffId))
      .innerJoin(subjects, eq(subjects.id, timetableSlots.subjectId))
      .leftJoin(lessonCovers, coverOf(timetableSlots, date))
      .leftJoin(coverStaff, eq(coverStaff.id, lessonCovers.coverStaffId))
      .where(eq(timetableSlots.dayOfWeek, dayOfWeekOf(date)))
      .orderBy(asc(timetableSlots.classId), asc(timetableSlots.periodNumber)),
  ]);
  return { date, classes: buildRegisters(classRows, records, firstPeriods) };
}
