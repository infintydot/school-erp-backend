import { and, asc, desc, eq, ilike, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { buildStudentProgress, type StudentProgressView } from './student-progress.js';
import {
  buildGoalsView,
  deleteSubjectGoal,
  saveSubjectGoal,
  type GoalsView,
  type SubjectGoalItem,
} from '../goals/goals.service.js';
export type { StudentProgressView } from './student-progress.js';
import {
  aiSmartNotes,
  announcements,
  attendanceRecords,
  behaviorRatings,
  classes,
  doubtTickets,
  examMarks,
  exams,
  homeworkAssignments,
  homeworkSubmissions,
  libraryBooks,
  libraryLoans,
  parentBroadcasts,
  ptaAppointments,
  staffProfiles,
  studentBadges,
  students,
  subjects,
  subjectTeacherAssignments,
  timetableSlots,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type {
  AwardBadgeInput,
  BookPtaInput,
  CreateDoubtTicketInput,
  LibrarySearchQuery,
} from './portals.schemas.js';

export interface StudentDashboardView {
  profile: {
    id: string;
    admissionNumber: string;
    rollNumber: string | null;
    fullName: string;
    photoUrl: string | null;
    bloodGroup: string | null;
  };
  classInfo: {
    id: string;
    gradeName: string;
    section: string;
    classTeacherName: string | null;
  } | null;
  subjectTeachers: Array<{
    subjectId: string;
    subjectName: string;
    teacherName: string;
  }>;
  timetable: Array<{
    dayOfWeek: number;
    periodNumber: number;
    startTime: string;
    endTime: string;
    roomNumber: string | null;
    subjectName: string;
    teacherName: string;
  }>;
}


export interface ParentChildSummary {
  id: string;
  admissionNumber: string;
  rollNumber: string | null;
  fullName: string;
  photoUrl: string | null;
  classId: string | null;
  gradeName: string | null;
  section: string | null;
}

export interface ParentChildOverview {
  child: ParentChildSummary & { classTeacherName: string | null };
  todayAttendance: {
    date: string;
    status: string; // present | absent | late | excused | not_marked
  };
  pendingHomeworkCount: number;
  recentMarks: Array<{
    examTitle: string;
    subjectName: string;
    marksObtained: number;
    maxMarks: number;
    percentage: number;
    bucket: string;
    isAbsent: boolean;
    examDate: string;
  }>;
  latestBehavior: {
    category: string;
    rating: number;
    notes: string | null;
    ratedOn: string;
  } | null;
}

export interface ParentAttendanceActivityReport {
  summary: {
    totalDays: number;
    presentDays: number;
    absentDays: number;
    lateDays: number;
    attendancePercentage: number;
  };
  attendanceHistory: Array<{
    attendanceDate: string;
    status: string;
    remarks: string | null;
  }>;
  behaviorRatings: Array<{
    id: string;
    category: string;
    rating: number;
    notes: string | null;
    ratedOn: string;
  }>;
}

export interface PortalsService {
  // Teacher/Admin feeders
  awardBadge(
    tenant: TenantContext,
    input: AwardBadgeInput,
    actorUserId: string,
  ): Promise<typeof studentBadges.$inferSelect>;

  // Tier 3C: Student Portal
  getStudentDashboard(tenant: TenantContext, studentAuthUserId: string): Promise<StudentDashboardView>;
  getStudentProgress(tenant: TenantContext, studentAuthUserId: string): Promise<StudentProgressView>;
  getStudentGoals(tenant: TenantContext, studentAuthUserId: string): Promise<GoalsView>;
  setStudentGoal(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
    targetPercentage: number,
  ): Promise<{ subject: SubjectGoalItem; hint: string | null }>;
  deleteStudentGoal(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
  ): Promise<GoalsView>;
  getChildGoals(tenant: TenantContext, parentAuthUserId: string, studentId: string): Promise<GoalsView>;
  getChildProgress(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<StudentProgressView>;
  createStudentDoubt(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: CreateDoubtTicketInput,
  ): Promise<typeof doubtTickets.$inferSelect>;
  listStudentDoubts(
    tenant: TenantContext,
    studentAuthUserId: string,
  ): Promise<Array<(typeof doubtTickets.$inferSelect) & { subjectName?: string }>>;
  getStudentGamification(
    tenant: TenantContext,
    studentAuthUserId: string,
  ): Promise<{ totalBadges: number; badges: Array<typeof studentBadges.$inferSelect> }>;
  getStudentLibrary(
    tenant: TenantContext,
    studentAuthUserId: string,
    query: LibrarySearchQuery,
  ): Promise<{
    catalog: Array<typeof libraryBooks.$inferSelect>;
    myLoans: Array<{
      id: string;
      bookTitle: string;
      author: string;
      borrowedAt: string;
      dueDate: string;
      returnedAt: string | null;
      status: string;
    }>;
  }>;
  getStudentAiNotes(
    tenant: TenantContext,
    studentAuthUserId: string,
  ): Promise<Array<(typeof aiSmartNotes.$inferSelect) & { subjectName?: string }>>;

  // Tier 3D: Parent Portal
  listParentChildren(tenant: TenantContext, parentAuthUserId: string): Promise<ParentChildSummary[]>;
  getChildOverview(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentChildOverview>;
  getChildAttendanceAndActivity(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentAttendanceActivityReport>;
  getChildNotesAndAlerts(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<{
    teacherNotes: Array<{
      id: string;
      title: string;
      message: string;
      dueDate: string | null;
      createdAt: string;
    }>;
    schoolAnnouncements: Array<{
      id: string;
      title: string;
      body: string;
      category: string;
      publishedAt: string;
    }>;
  }>;
  listChildPta(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<Array<typeof ptaAppointments.$inferSelect>>;
  bookChildPta(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
    input: BookPtaInput,
  ): Promise<typeof ptaAppointments.$inferSelect>;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export class PgPortalsService implements PortalsService {
  // --- Teacher/Admin Feeders ---

  async awardBadge(tenant: TenantContext, input: AwardBadgeInput, actorUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(studentBadges)
        .values({
          studentId: input.studentId,
          badgeCode: input.badgeCode,
          title: input.title,
          description: input.description ?? null,
          icon: input.icon ?? null,
          awardedByUserId: actorUserId,
        })
        .returning();
      return created!;
    });
  }

  // --- Tier 3C: Student Portal ---

  async getStudentDashboard(
    tenant: TenantContext,
    studentAuthUserId: string,
  ): Promise<StudentDashboardView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);

      let classInfo: StudentDashboardView['classInfo'] = null;
      let subjectTeachers: StudentDashboardView['subjectTeachers'] = [];
      let timetable: StudentDashboardView['timetable'] = [];

      if (student.classId) {
        const [clsRow] = await db
          .select({
            id: classes.id,
            gradeName: classes.gradeName,
            section: classes.section,
            classTeacherName: staffProfiles.fullName,
          })
          .from(classes)
          .leftJoin(staffProfiles, eq(classes.classTeacherStaffId, staffProfiles.id))
          .where(eq(classes.id, student.classId))
          .limit(1);

        if (clsRow) {
          classInfo = clsRow;
        }

        const [assignments, slots] = await Promise.all([
          db
            .select({
              subjectId: subjects.id,
              subjectName: subjects.name,
              teacherName: staffProfiles.fullName,
            })
            .from(subjectTeacherAssignments)
            .innerJoin(subjects, eq(subjectTeacherAssignments.subjectId, subjects.id))
            .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
            .where(eq(subjectTeacherAssignments.classId, student.classId)),
          db
            .select({
              dayOfWeek: timetableSlots.dayOfWeek,
              periodNumber: timetableSlots.periodNumber,
              startTime: timetableSlots.startTime,
              endTime: timetableSlots.endTime,
              roomNumber: timetableSlots.roomNumber,
              subjectName: subjects.name,
              teacherName: staffProfiles.fullName,
            })
            .from(timetableSlots)
            .innerJoin(subjects, eq(timetableSlots.subjectId, subjects.id))
            .innerJoin(staffProfiles, eq(timetableSlots.staffId, staffProfiles.id))
            .where(eq(timetableSlots.classId, student.classId))
            .orderBy(asc(timetableSlots.dayOfWeek), asc(timetableSlots.periodNumber)),
        ]);

        subjectTeachers = assignments;
        timetable = slots;
      }

      return {
        profile: {
          id: student.id,
          admissionNumber: student.admissionNumber,
          rollNumber: student.rollNumber,
          fullName: student.fullName,
          photoUrl: student.photoUrl,
          bloodGroup: student.bloodGroup,
        },
        classInfo,
        subjectTeachers,
        timetable,
      };
    });
  }

  async getStudentProgress(
    tenant: TenantContext,
    studentAuthUserId: string,
  ): Promise<StudentProgressView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      return buildStudentProgress(db, student.id, { publishedOnly: true });
    });
  }

  async getStudentGoals(tenant: TenantContext, studentAuthUserId: string): Promise<GoalsView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      return buildGoalsView(db, student);
    });
  }

  async setStudentGoal(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
    targetPercentage: number,
  ): Promise<{ subject: SubjectGoalItem; hint: string | null }> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      return saveSubjectGoal(db, student, subjectId, targetPercentage, studentAuthUserId);
    });
  }

  async deleteStudentGoal(
    tenant: TenantContext,
    studentAuthUserId: string,
    subjectId: string,
  ): Promise<GoalsView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      return deleteSubjectGoal(db, student, subjectId);
    });
  }

  /** A parent's view of a linked child's goals. Parents cannot set them. */
  async getChildGoals(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<GoalsView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);
      return buildGoalsView(db, child);
    });
  }

  /** A parent's child: published marks only, same shape as the student's own progress. */
  async getChildProgress(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<StudentProgressView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);
      return buildStudentProgress(db, child.id, { publishedOnly: true });
    });
  }

  async createStudentDoubt(
    tenant: TenantContext,
    studentAuthUserId: string,
    input: CreateDoubtTicketInput,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      if (!student.classId) {
        throw new BadRequestError('Student is not assigned to a class yet');
      }

      // Auto-route directly to the Subject Teacher assigned to this class + subject
      const [assignment] = await db
        .select({ staffId: subjectTeacherAssignments.staffId })
        .from(subjectTeacherAssignments)
        .where(
          and(
            eq(subjectTeacherAssignments.classId, student.classId),
            eq(subjectTeacherAssignments.subjectId, input.subjectId),
          ),
        )
        .limit(1);

      const [created] = await db
        .insert(doubtTickets)
        .values({
          studentId: student.id,
          classId: student.classId,
          subjectId: input.subjectId,
          assignedStaffId: assignment?.staffId ?? null,
          chapterTopic: input.chapterTopic ?? null,
          question: input.question,
          status: 'pending',
        })
        .returning();

      return created!;
    });
  }

  async listStudentDoubts(tenant: TenantContext, studentAuthUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      const rows = await db
        .select({
          ticket: doubtTickets,
          subjectName: subjects.name,
        })
        .from(doubtTickets)
        .leftJoin(subjects, eq(doubtTickets.subjectId, subjects.id))
        .where(eq(doubtTickets.studentId, student.id))
        .orderBy(desc(doubtTickets.createdAt))
        .limit(50);
      return rows.map((r) => ({
        ...r.ticket,
        subjectName: r.subjectName ?? undefined,
      }));
    });
  }

  async getStudentGamification(tenant: TenantContext, studentAuthUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      const badges = await db
        .select()
        .from(studentBadges)
        .where(eq(studentBadges.studentId, student.id))
        .orderBy(desc(studentBadges.awardedAt));

      return { totalBadges: badges.length, badges };
    });
  }

  async getStudentLibrary(
    tenant: TenantContext,
    studentAuthUserId: string,
    query: LibrarySearchQuery,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);

      const catalogConditions = [];
      if (query.category) {
        catalogConditions.push(eq(libraryBooks.category, query.category));
      }
      if (query.search) {
        const pattern = `%${query.search}%`;
        catalogConditions.push(
          or(ilike(libraryBooks.title, pattern), ilike(libraryBooks.author, pattern)),
        );
      }

      const [catalog, loans] = await Promise.all([
        db
          .select()
          .from(libraryBooks)
          .where(catalogConditions.length > 0 ? and(...catalogConditions) : undefined)
          .orderBy(asc(libraryBooks.title))
          .limit(50),
        db
          .select({
            id: libraryLoans.id,
            bookTitle: libraryBooks.title,
            author: libraryBooks.author,
            borrowedAt: libraryLoans.borrowedAt,
            dueDate: libraryLoans.dueDate,
            returnedAt: libraryLoans.returnedAt,
            status: libraryLoans.status,
          })
          .from(libraryLoans)
          .innerJoin(libraryBooks, eq(libraryLoans.bookId, libraryBooks.id))
          .where(eq(libraryLoans.studentId, student.id))
          .orderBy(desc(libraryLoans.borrowedAt)),
      ]);

      return {
        catalog,
        myLoans: loans.map((l) => ({
          ...l,
          borrowedAt: l.borrowedAt.toISOString(),
          returnedAt: l.returnedAt ? l.returnedAt.toISOString() : null,
        })),
      };
    });
  }

  async getStudentAiNotes(tenant: TenantContext, studentAuthUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudentByAuthUser(db, studentAuthUserId);
      const rows = await db
        .select({
          note: aiSmartNotes,
          subjectName: subjects.name,
        })
        .from(aiSmartNotes)
        .leftJoin(subjects, eq(aiSmartNotes.subjectId, subjects.id))
        .where(eq(aiSmartNotes.studentId, student.id))
        .orderBy(desc(aiSmartNotes.generatedAt))
        .limit(30);
      return rows.map((r) => ({
        ...r.note,
        subjectName: r.subjectName ?? undefined,
      }));
    });
  }

  // --- Tier 3D: Parent Portal (Strict Child Ownership Enforced) ---

  async listParentChildren(
    tenant: TenantContext,
    parentAuthUserId: string,
  ): Promise<ParentChildSummary[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      return db
        .select({
          id: students.id,
          admissionNumber: students.admissionNumber,
          rollNumber: students.rollNumber,
          fullName: students.fullName,
          photoUrl: students.photoUrl,
          classId: students.classId,
          gradeName: classes.gradeName,
          section: classes.section,
        })
        .from(students)
        .leftJoin(classes, eq(students.classId, classes.id))
        .where(eq(students.parentAuthUserId, parentAuthUserId))
        .orderBy(asc(students.fullName));
    });
  }

  async getChildOverview(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentChildOverview> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);
      const today = todayIsoDate();

      const [clsRow, todayAtt, recentMarks, latestBehaviorRow, hwRows] = await Promise.all([
        child.classId
          ? db
              .select({
                gradeName: classes.gradeName,
                section: classes.section,
                classTeacherName: staffProfiles.fullName,
              })
              .from(classes)
              .leftJoin(staffProfiles, eq(classes.classTeacherStaffId, staffProfiles.id))
              .where(eq(classes.id, child.classId))
              .limit(1)
          : Promise.resolve([]),
        db
          .select({ status: attendanceRecords.status })
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.studentId, child.id),
              eq(attendanceRecords.attendanceDate, today),
            ),
          )
          .limit(1),
        db
          .select({
            examTitle: exams.title,
            subjectName: subjects.name,
            marksObtained: examMarks.marksObtained,
            maxMarks: exams.maxMarks,
            percentage: examMarks.percentage,
            bucket: examMarks.bucket,
            isAbsent: examMarks.isAbsent,
            examDate: exams.examDate,
          })
          .from(examMarks)
          .innerJoin(exams, eq(examMarks.examId, exams.id))
          .innerJoin(subjects, eq(exams.subjectId, subjects.id))
          .where(and(eq(examMarks.studentId, child.id), isNotNull(exams.marksPublishedAt)))
          .orderBy(desc(exams.examDate))
          .limit(5),
        db
          .select({
            category: behaviorRatings.category,
            rating: behaviorRatings.rating,
            notes: behaviorRatings.notes,
            ratedOn: behaviorRatings.ratedOn,
          })
          .from(behaviorRatings)
          .where(eq(behaviorRatings.studentId, child.id))
          .orderBy(desc(behaviorRatings.ratedOn), desc(behaviorRatings.createdAt))
          .limit(1),
        child.classId
          ? db
              .select({
                id: homeworkAssignments.id,
                submissionStatus: homeworkSubmissions.status,
              })
              .from(homeworkAssignments)
              .leftJoin(
                homeworkSubmissions,
                and(
                  eq(homeworkSubmissions.homeworkId, homeworkAssignments.id),
                  eq(homeworkSubmissions.studentId, child.id),
                ),
              )
              .where(eq(homeworkAssignments.classId, child.classId))
          : Promise.resolve([]),
      ]);

      const pendingHomeworkCount = hwRows.filter(
        (h) => !h.submissionStatus || h.submissionStatus === 'returned',
      ).length;

      return {
        child: {
          id: child.id,
          admissionNumber: child.admissionNumber,
          rollNumber: child.rollNumber,
          fullName: child.fullName,
          photoUrl: child.photoUrl,
          classId: child.classId,
          gradeName: clsRow[0]?.gradeName ?? null,
          section: clsRow[0]?.section ?? null,
          classTeacherName: clsRow[0]?.classTeacherName ?? null,
        },
        todayAttendance: {
          date: today,
          status: todayAtt[0]?.status ?? 'not_marked',
        },
        pendingHomeworkCount,
        recentMarks,
        latestBehavior: latestBehaviorRow[0] ?? null,
      };
    });
  }

  async getChildAttendanceAndActivity(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentAttendanceActivityReport> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);

      const [attRows, behaviorRows] = await Promise.all([
        db
          .select({
            attendanceDate: attendanceRecords.attendanceDate,
            status: attendanceRecords.status,
            remarks: attendanceRecords.remarks,
          })
          .from(attendanceRecords)
          .where(eq(attendanceRecords.studentId, child.id))
          .orderBy(desc(attendanceRecords.attendanceDate))
          .limit(90),
        db
          .select({
            id: behaviorRatings.id,
            category: behaviorRatings.category,
            rating: behaviorRatings.rating,
            notes: behaviorRatings.notes,
            ratedOn: behaviorRatings.ratedOn,
          })
          .from(behaviorRatings)
          .where(eq(behaviorRatings.studentId, child.id))
          .orderBy(desc(behaviorRatings.ratedOn))
          .limit(50),
      ]);

      const totalDays = attRows.length;
      const presentDays = attRows.filter((r) => r.status === 'present').length;
      const absentDays = attRows.filter((r) => r.status === 'absent').length;
      const lateDays = attRows.filter((r) => r.status === 'late').length;

      return {
        summary: {
          totalDays,
          presentDays,
          absentDays,
          lateDays,
          attendancePercentage:
            totalDays > 0 ? Math.round(((presentDays + lateDays) / totalDays) * 10000) / 100 : 0,
        },
        attendanceHistory: attRows,
        behaviorRatings: behaviorRows,
      };
    });
  }

  async getChildNotesAndAlerts(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);

      const [broadcasts, notices] = await Promise.all([
        child.classId
          ? db
              .select()
              .from(parentBroadcasts)
              .where(eq(parentBroadcasts.classId, child.classId))
              .orderBy(desc(parentBroadcasts.createdAt))
              .limit(30)
          : Promise.resolve([]),
        db
          .select()
          .from(announcements)
          .where(
            and(
              inArray(announcements.targetAudience, ['all', 'parents']),
              or(
                sql`${announcements.expiresAt} IS NULL`,
                sql`${announcements.expiresAt} > NOW()`,
              ),
              child.classId
                ? or(
                    sql`${announcements.targetClassId} IS NULL`,
                    eq(announcements.targetClassId, child.classId),
                  )
                : sql`${announcements.targetClassId} IS NULL`,
            ),
          )
          .orderBy(desc(announcements.publishedAt))
          .limit(30),
      ]);

      return {
        teacherNotes: broadcasts.map((b) => ({
          id: b.id,
          title: b.title,
          message: b.message,
          dueDate: b.dueDate,
          createdAt: b.createdAt.toISOString(),
        })),
        schoolAnnouncements: notices.map((n) => ({
          id: n.id,
          title: n.title,
          body: n.body,
          category: n.category,
          publishedAt: n.publishedAt.toISOString(),
        })),
      };
    });
  }

  async listChildPta(tenant: TenantContext, parentAuthUserId: string, studentId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);
      return db
        .select()
        .from(ptaAppointments)
        .where(eq(ptaAppointments.studentId, child.id))
        .orderBy(desc(ptaAppointments.scheduledStart));
    });
  }

  async bookChildPta(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
    input: BookPtaInput,
  ) {
    if (input.scheduledEnd <= input.scheduledStart) {
      throw new BadRequestError('scheduledEnd must be after scheduledStart');
    }

    return withTenantDb(tenant.schemaName, async (db) => {
      const child = await this.requireOwnedChild(db, parentAuthUserId, studentId);
      if (!child.classId) {
        throw new BadRequestError('Child is not assigned to a class yet');
      }

      const [cls] = await db
        .select({ classTeacherStaffId: classes.classTeacherStaffId })
        .from(classes)
        .where(eq(classes.id, child.classId))
        .limit(1);

      if (!cls?.classTeacherStaffId) {
        throw new BadRequestError('No Class Teacher is assigned to this class yet');
      }

      const [created] = await db
        .insert(ptaAppointments)
        .values({
          studentId: child.id,
          classId: child.classId,
          requestedByUserId: parentAuthUserId,
          teacherStaffId: cls.classTeacherStaffId,
          scheduledStart: input.scheduledStart,
          scheduledEnd: input.scheduledEnd,
          status: 'requested',
          parentAgenda: input.parentAgenda,
        })
        .returning();

      return created!;
    });
  }

  // --- Ownership Guards ---

  private async requireStudentByAuthUser(db: TenantDb, authUserId: string) {
    const [student] = await db
      .select()
      .from(students)
      .where(eq(students.authUserId, authUserId))
      .limit(1);

    if (!student) {
      throw new NotFoundError('Student profile not linked to your account');
    }
    return student;
  }

  private async requireOwnedChild(db: TenantDb, parentAuthUserId: string, studentId: string) {
    const [child] = await db
      .select()
      .from(students)
      .where(eq(students.id, studentId))
      .limit(1);

    if (!child) {
      throw new NotFoundError('Student record not found');
    }
    if (child.parentAuthUserId !== parentAuthUserId) {
      throw new ForbiddenError('You can only access records for your own children');
    }
    return child;
  }
}
