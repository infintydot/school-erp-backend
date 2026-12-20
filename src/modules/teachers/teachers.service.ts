import { and, asc, count, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  attendanceRecords,
  behaviorRatings,
  classes,
  doubtTickets,
  examMarks,
  exams,
  examSectionMarks,
  examSections,
  parentBroadcasts,
  ptaAppointments,
  staffProfiles,
  students,
  subjects,
  syllabusTopics,
  tenantAuditLogs,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../lib/errors.js';
import { hasAnyPermission } from '../../auth/roles.js';
import { ATTENDANCE_SUMMARY_DAYS, summarizeAttendance, type AttendanceSummary } from './attendance-summary.js';
import {
  computePercentageAndBucket,
  type MarkBucket,
  type PerformanceBucket,
} from './bucketing.js';
import {
  getExamAccess,
  isClassTeacherOf,
  isSubjectTeacherOf,
  teachesClass,
  managesAllDoubts,
  managesAllExams,
  requireExamEdit,
  teachesExam,
  viewsAllExams,
  type TeachersActor,
} from './teaching-access.js';
import {
  assertCanMarkAttendance,
  loadAttendanceSheet,
  loadTeachingDay,
  loadTeachingRoster,
  seesOnlyOwnStudents,
  type AttendanceSheet,
  type TeachingDay,
} from './class-workspace.js';
import { schoolToday } from '../homework/homework.service.js';
import { sectionsTotal } from './teachers.schemas.js';
import { buildClassAnalytics, type ClassAnalytics } from './class-analytics.js';
import { buildStudentProgress, type StudentProgressView } from '../portals/student-progress.js';
import type {
  BulkAttendanceInput,
  BulkMarksEntryInput,
  CreateBehaviorRatingInput,
  CreateBroadcastInput,
  CreateExamInput,
  CreateSyllabusTopicInput,
  ExamSectionInput,
  ListDoubtsQuery,
  PublishMarksInput,
  ResolveDoubtInput,
  SetExamSectionsInput,
  UpdateExamInput,
  UpdatePtaAppointmentInput,
  UpdateSyllabusTopicInput,
} from './teachers.schemas.js';

type ExamRow = typeof exams.$inferSelect;
type ExamSectionRow = typeof examSections.$inferSelect;

export interface ExamSectionView {
  id: string;
  label: string;
  marksPerQuestion: number;
  questionCount: number;
  maxMarks: number;
}

export interface ExamMarksSheet {
  exam: {
    id: string;
    title: string;
    examType: string;
    examDate: string;
    maxMarks: number;
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    /** null = draft, hidden from students and parents. */
    marksPublishedAt: string | null;
  };
  canEdit: boolean;
  sections: ExamSectionView[];
  students: Array<{
    studentId: string;
    fullName: string;
    rollNumber: string | null;
    /** null until marks (or an absence) are saved. */
    mark: {
      marksObtained: number;
      percentage: number;
      bucket: MarkBucket;
      isAbsent: boolean;
      remarks: string | null;
      sectionMarks: Array<{ sectionId: string; marksObtained: number }>;
    } | null;
  }>;
}

export interface PublishMarksResult {
  examId: string;
  marksPublishedAt: string | null;
}

export interface BulkAttendanceSummary {
  classId: string;
  attendanceDate: string;
  totalMarked: number;
  presentCount: number;
  absentCount: number;
  lateCount: number;
  excusedCount: number;
  absentStudentIds: string[];
}

export interface BulkMarksResult {
  examId: string;
  totalEntered: number;
  absentCount: number;
  clearedCount: number;
  bucketCounts: Record<PerformanceBucket, number>;
  weakStudentIds: string[];
  highStudentIds: string[];
}

export interface BucketedStudent {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  marksObtained: number;
  percentage: number;
}

export interface ExamBucketingReport {
  exam: {
    id: string;
    title: string;
    examType: string;
    examDate: string;
    maxMarks: number;
    chapterTopic: string | null;
  };
  stats: {
    /** Everyone with saved marks or an absence. The other figures leave absent students out. */
    totalStudents: number;
    absentCount: number;
    averagePercentage: number;
    highestMarks: number;
    lowestMarks: number;
  };
  buckets: Record<PerformanceBucket, BucketedStudent[]>;
}

export interface SyllabusProgressReport {
  totalTopics: number;
  completedTopics: number;
  inProgressTopics: number;
  pendingTopics: number;
  completionPercentage: number;
  topics: Array<typeof syllabusTopics.$inferSelect>;
}

export interface TeachersService {
  // Tier 3A: Class Teacher
  markBulkAttendance(
    tenant: TenantContext,
    input: BulkAttendanceInput,
    actor: TeachersActor,
  ): Promise<BulkAttendanceSummary>;
  getAttendanceSheet(
    tenant: TenantContext,
    classId: string,
    date: string | undefined,
    actor: TeachersActor,
  ): Promise<AttendanceSheet>;
  getTeachingDay(tenant: TenantContext, actor: TeachersActor): Promise<TeachingDay>;
  getTeachingRoster(
    tenant: TenantContext,
    classId: string,
    subjectId: string,
    actor: TeachersActor,
  ): ReturnType<typeof loadTeachingRoster>;
  getClassAttendance(
    tenant: TenantContext,
    classId: string,
    date: string,
    actor: TeachersActor,
  ): Promise<Array<typeof attendanceRecords.$inferSelect>>;
  createParentBroadcast(
    tenant: TenantContext,
    input: CreateBroadcastInput,
    actor: TeachersActor,
  ): Promise<typeof parentBroadcasts.$inferSelect>;
  listClassBroadcasts(
    tenant: TenantContext,
    classId: string,
    actor: TeachersActor,
  ): Promise<Array<typeof parentBroadcasts.$inferSelect>>;
  deleteParentBroadcast(
    tenant: TenantContext,
    broadcastId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
  createBehaviorRating(
    tenant: TenantContext,
    input: CreateBehaviorRatingInput,
    actor: TeachersActor,
  ): Promise<typeof behaviorRatings.$inferSelect>;
  listStudentBehaviorRatings(
    tenant: TenantContext,
    studentId: string,
    actor: TeachersActor,
  ): Promise<Array<typeof behaviorRatings.$inferSelect>>;
  deleteBehaviorRating(
    tenant: TenantContext,
    ratingId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
  listPtaAppointments(
    tenant: TenantContext,
    filters: { classId?: string; status?: string },
    actor: TeachersActor,
  ): Promise<
    Array<
      (typeof ptaAppointments.$inferSelect) & {
        studentName?: string;
        parentName?: string;
      }
    >
  >;
  updatePtaAppointment(
    tenant: TenantContext,
    appointmentId: string,
    input: UpdatePtaAppointmentInput,
    actor: TeachersActor,
  ): Promise<typeof ptaAppointments.$inferSelect>;

  // Tier 3B: Subject Teacher & Exam Coordinator
  createExam(
    tenant: TenantContext,
    input: CreateExamInput,
    actor: TeachersActor,
  ): Promise<typeof exams.$inferSelect>;
  /** With `actor`: only exams whose marks that person may see. Without: the school timetable. */
  listExams(
    tenant: TenantContext,
    filters: { classId?: string; subjectId?: string; examType?: string },
    actor?: TeachersActor,
  ): Promise<Array<typeof exams.$inferSelect>>;
  updateExam(
    tenant: TenantContext,
    examId: string,
    input: UpdateExamInput,
    actor: TeachersActor,
  ): Promise<typeof exams.$inferSelect>;
  deleteExam(
    tenant: TenantContext,
    examId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
  enterBulkMarks(
    tenant: TenantContext,
    examId: string,
    input: BulkMarksEntryInput,
    actor: TeachersActor,
  ): Promise<BulkMarksResult>;
  getExamMarksSheet(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<ExamMarksSheet>;
  setExamSections(
    tenant: TenantContext,
    examId: string,
    input: SetExamSectionsInput,
    actor: TeachersActor,
  ): Promise<ExamSectionView[]>;
  publishExamMarks(
    tenant: TenantContext,
    examId: string,
    input: PublishMarksInput,
    actor: TeachersActor,
  ): Promise<PublishMarksResult>;
  unpublishExamMarks(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<PublishMarksResult>;
  getExamBucketing(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<ExamBucketingReport>;
  getClassAnalytics(
    tenant: TenantContext,
    target: { classId: string; subjectId: string },
    actor: TeachersActor,
  ): Promise<ClassAnalytics>;
  /** A student in a class the actor teaches (or any class, for admins). Includes drafts. */
  getStudentProgressForStaff(
    tenant: TenantContext,
    studentId: string,
    actor: TeachersActor,
  ): Promise<StudentProgressView>;
  getStudentAttendanceForStaff(
    tenant: TenantContext,
    studentId: string,
    actor: TeachersActor,
  ): Promise<AttendanceSummary>;
  listDoubtQueue(
    tenant: TenantContext,
    query: ListDoubtsQuery,
    actor: TeachersActor,
  ): Promise<
    Array<
      (typeof doubtTickets.$inferSelect) & {
        studentName?: string;
        subjectName?: string;
      }
    >
  >;
  resolveDoubtTicket(
    tenant: TenantContext,
    ticketId: string,
    input: ResolveDoubtInput,
    actor: TeachersActor,
  ): Promise<typeof doubtTickets.$inferSelect>;
  getSyllabusProgress(
    tenant: TenantContext,
    classId: string,
    subjectId: string,
  ): Promise<SyllabusProgressReport>;
  createSyllabusTopic(
    tenant: TenantContext,
    input: CreateSyllabusTopicInput,
    actorUserId: string,
  ): Promise<typeof syllabusTopics.$inferSelect>;
  updateSyllabusTopic(
    tenant: TenantContext,
    topicId: string,
    input: UpdateSyllabusTopicInput,
    actorUserId: string,
  ): Promise<typeof syllabusTopics.$inferSelect>;
  deleteSyllabusTopic(
    tenant: TenantContext,
    topicId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
}

function toSectionView(section: ExamSectionRow): ExamSectionView {
  return {
    id: section.id,
    label: section.label,
    marksPerQuestion: section.marksPerQuestion,
    questionCount: section.questionCount,
    maxMarks: section.marksPerQuestion * section.questionCount,
  };
}

/** Messages to parents and conduct ratings belong to the class teacher of that class. */
async function requireClassTeacher(db: TenantDb, actor: TeachersActor, classId: string, message: string) {
  const result = await db.execute<{ ok: boolean }>(sql`SELECT ${isClassTeacherOf(db, actor.userId, classId)} AS ok`);
  if (result.rows[0]?.ok !== true) throw new ForbiddenError(message);
}

/** SQL condition: the parent asked this teacher, or the teacher of the class they now have. */
function handlesMeeting(db: TenantDb, userId: string) {
  const asked = exists(
    db
      .select({ one: sql`1` })
      .from(staffProfiles)
      .where(and(eq(staffProfiles.id, ptaAppointments.teacherStaffId), eq(staffProfiles.authUserId, userId))),
  );
  return or(asked, isClassTeacherOf(db, userId, ptaAppointments.classId))!;
}

export class PgTeachersService implements TeachersService {
  async markBulkAttendance(
    tenant: TenantContext,
    input: BulkAttendanceInput,
    actor: TeachersActor,
  ): Promise<BulkAttendanceSummary> {
    return withTenantDb(tenant.schemaName, async (db) => {
      await assertCanMarkAttendance(db, actor, {
        classId: input.classId,
        attendanceDate: input.attendanceDate,
        studentIds: input.entries.map((entry) => entry.studentId),
        today: schoolToday(tenant.timezone),
      });
      const now = new Date();
      let presentCount = 0;
      let absentCount = 0;
      let lateCount = 0;
      let excusedCount = 0;
      const absentStudentIds: string[] = [];

      // One statement for the whole class. A student sent twice counts with the last status.
      const byStudent = new Map(input.entries.map((entry) => [entry.studentId, entry]));
      await db
        .insert(attendanceRecords)
        .values(
          [...byStudent.values()].map((entry) => ({
            classId: input.classId,
            studentId: entry.studentId,
            attendanceDate: input.attendanceDate,
            status: entry.status,
            remarks: entry.remarks ?? null,
            markedByUserId: actor.userId,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [attendanceRecords.studentId, attendanceRecords.attendanceDate],
          set: {
            classId: sql`excluded.class_id`,
            status: sql`excluded.status`,
            remarks: sql`excluded.remarks`,
            markedByUserId: sql`excluded.marked_by_user_id`,
            updatedAt: now,
          },
        });

      for (const entry of input.entries) {
        if (entry.status === 'present') presentCount += 1;
        else if (entry.status === 'absent') {
          absentCount += 1;
          absentStudentIds.push(entry.studentId);
        } else if (entry.status === 'late') lateCount += 1;
        else if (entry.status === 'excused') excusedCount += 1;
      }

      return {
        classId: input.classId,
        attendanceDate: input.attendanceDate,
        totalMarked: input.entries.length,
        presentCount,
        absentCount,
        lateCount,
        excusedCount,
        absentStudentIds,
      };
    });
  }

  async getAttendanceSheet(
    tenant: TenantContext,
    classId: string,
    date: string | undefined,
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, (db) =>
      loadAttendanceSheet(db, actor, classId, date ?? schoolToday(tenant.timezone)),
    );
  }

  async getTeachingDay(tenant: TenantContext, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, (db) => loadTeachingDay(db, actor, schoolToday(tenant.timezone)));
  }

  async getTeachingRoster(tenant: TenantContext, classId: string, subjectId: string, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, (db) => loadTeachingRoster(db, actor, classId, subjectId));
  }

  async getClassAttendance(tenant: TenantContext, classId: string, date: string, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      if (seesOnlyOwnStudents(actor)) {
        const result = await db.execute<{ ok: boolean }>(
          sql`SELECT ${teachesClass(db, actor.userId, classId)} AS ok`,
        );
        if (!result.rows[0]?.ok) throw new ForbiddenError('You can only see attendance for classes you teach');
      }
      return db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.classId, classId),
            eq(attendanceRecords.attendanceDate, date),
          ),
        );
    });
  }

  async createParentBroadcast(
    tenant: TenantContext,
    input: CreateBroadcastInput,
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      await requireClassTeacher(db, actor, input.classId, 'You can only write to parents of your own class');
      const [created] = await db
        .insert(parentBroadcasts)
        .values({
          classId: input.classId,
          title: input.title,
          message: input.message,
          dueDate: input.dueDate ?? null,
          sentByUserId: actor.userId,
        })
        .returning();
      return created!;
    });
  }

  async listClassBroadcasts(tenant: TenantContext, classId: string, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      if (!viewsAllExams(actor)) {
        const result = await db.execute<{ ok: boolean }>(
          sql`SELECT ${teachesClass(db, actor.userId, classId)} AS ok`,
        );
        if (result.rows[0]?.ok !== true) {
          throw new ForbiddenError('You can only see messages of a class you teach');
        }
      }
      return db
        .select()
        .from(parentBroadcasts)
        .where(eq(parentBroadcasts.classId, classId))
        .orderBy(desc(parentBroadcasts.createdAt))
        .limit(50);
    });
  }

  async createBehaviorRating(
    tenant: TenantContext,
    input: CreateBehaviorRatingInput,
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [student] = await db
        .select({ classId: students.classId })
        .from(students)
        .where(eq(students.id, input.studentId))
        .limit(1);
      if (!student) throw new NotFoundError('Student not found');
      // The student's real class decides, not the one that was sent.
      if (student.classId !== input.classId) throw new BadRequestError('This student is not in that class');
      await requireClassTeacher(db, actor, input.classId, 'You can only rate students of your own class');
      const [created] = await db
        .insert(behaviorRatings)
        .values({
          studentId: input.studentId,
          classId: input.classId,
          category: input.category,
          rating: input.rating,
          notes: input.notes ?? null,
          ratedByUserId: actor.userId,
          ratedOn: input.ratedOn,
        })
        .returning();
      return created!;
    });
  }

  async listStudentBehaviorRatings(tenant: TenantContext, studentId: string, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      await this.requireStudentView(db, studentId, actor);
      return db
        .select()
        .from(behaviorRatings)
        .where(eq(behaviorRatings.studentId, studentId))
        .orderBy(desc(behaviorRatings.ratedOn), desc(behaviorRatings.createdAt))
        .limit(50);
    });
  }

  async listPtaAppointments(
    tenant: TenantContext,
    filters: { classId?: string; status?: string },
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [handlesMeeting(db, actor.userId)];
      if (filters.classId) conditions.push(eq(ptaAppointments.classId, filters.classId));
      if (filters.status) conditions.push(eq(ptaAppointments.status, filters.status));
      const rows = await db
        .select({
          appointment: ptaAppointments,
          studentName: students.fullName,
          parentName: students.parentName,
        })
        .from(ptaAppointments)
        .leftJoin(students, eq(ptaAppointments.studentId, students.id))
        .where(and(...conditions))
        .orderBy(asc(ptaAppointments.scheduledStart));
      return rows.map((r) => ({
        ...r.appointment,
        studentName: r.studentName ?? undefined,
        parentName: r.parentName ?? undefined,
      }));
    });
  }

  async updatePtaAppointment(
    tenant: TenantContext,
    appointmentId: string,
    input: UpdatePtaAppointmentInput,
    actor: TeachersActor,
  ) {
    if (input.scheduledStart && input.scheduledEnd && input.scheduledEnd <= input.scheduledStart) {
      throw new BadRequestError('scheduledEnd must be after scheduledStart');
    }

    return withTenantDb(tenant.schemaName, async (db) => {
      const [updated] = await db
        .update(ptaAppointments)
        .set({
          status: input.status,
          ...(input.scheduledStart ? { scheduledStart: input.scheduledStart } : {}),
          ...(input.scheduledEnd ? { scheduledEnd: input.scheduledEnd } : {}),
          ...(input.meetingNotes !== undefined ? { meetingNotes: input.meetingNotes } : {}),
          ...(input.followUpAction !== undefined ? { followUpAction: input.followUpAction } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(ptaAppointments.id, appointmentId), handlesMeeting(db, actor.userId)))
        .returning();

      if (!updated) {
        throw new NotFoundError('PTA appointment not found');
      }
      return updated;
    });
  }

  async createExam(tenant: TenantContext, input: CreateExamInput, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      await requireExamEdit(db, actor, input);
      const [created] = await db
        .insert(exams)
        .values({
          academicYearId: input.academicYearId,
          classId: input.classId,
          subjectId: input.subjectId,
          title: input.title,
          examType: input.examType,
          examDate: input.examDate,
          startTime: input.startTime ?? null,
          endTime: input.endTime ?? null,
          roomNumber: input.roomNumber ?? null,
          invigilatorStaffId: input.invigilatorStaffId ?? null,
          instructions: input.instructions ?? null,
          maxMarks: input.maxMarks,
          chapterTopic: input.chapterTopic ?? null,
          createdByUserId: actor.userId,
        })
        .returning();
      await this.insertSections(db, created!.id, input.sections);
      return created!;
    });
  }

  async listExams(
    tenant: TenantContext,
    filters: { classId?: string; subjectId?: string; examType?: string },
    actor?: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, (db) => {
      const conditions = [];
      if (actor && !viewsAllExams(actor)) {
        conditions.push(teachesExam(db, actor.userId, exams.classId, exams.subjectId));
      }
      if (filters.classId) conditions.push(eq(exams.classId, filters.classId));
      if (filters.subjectId) conditions.push(eq(exams.subjectId, filters.subjectId));
      if (filters.examType) conditions.push(eq(exams.examType, filters.examType));
      return db
        .select()
        .from(exams)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(exams.examDate), asc(exams.startTime));
    });
  }

  async updateExam(
    tenant: TenantContext,
    examId: string,
    input: UpdateExamInput,
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId, { lock: true });
      if (!managesAllExams(actor)) {
        if (exam.createdByUserId !== actor.userId) {
          throw new ForbiddenError('You can only change exams that you created');
        }
        await requireExamEdit(db, actor, exam);
      }
      if (input.maxMarks !== undefined && input.maxMarks !== exam.maxMarks) {
        await this.changeMaxMarks(db, examId, input.maxMarks);
      }

      const [updated] = await db
        .update(exams)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.examType !== undefined ? { examType: input.examType } : {}),
          ...(input.examDate !== undefined ? { examDate: input.examDate } : {}),
          ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
          ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
          ...(input.roomNumber !== undefined ? { roomNumber: input.roomNumber } : {}),
          ...(input.invigilatorStaffId !== undefined
            ? { invigilatorStaffId: input.invigilatorStaffId }
            : {}),
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...(input.maxMarks !== undefined ? { maxMarks: input.maxMarks } : {}),
          ...(input.chapterTopic !== undefined ? { chapterTopic: input.chapterTopic } : {}),
        })
        .where(eq(exams.id, examId))
        .returning();
      if (!updated) throw new NotFoundError('Exam not found');
      return updated;
    });
  }

  async deleteExam(tenant: TenantContext, examId: string, actor?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({ id: exams.id, createdByUserId: exams.createdByUserId })
        .from(exams)
        .where(eq(exams.id, examId))
        .limit(1);
      if (!existing) throw new NotFoundError('Exam not found');

      if (actor) {
        const isPrivileged = hasAnyPermission(
          actor.effectiveRoles,
          ['exams:manage', 'school:master:manage'],
          actor.departmentPermissions ?? [],
        );
        if (!isPrivileged && existing.createdByUserId !== actor.userId) {
          throw new ForbiddenError('You can only delete exams that you created');
        }
      }

      await db.delete(exams).where(eq(exams.id, examId));
      return { deleted: true as const, id: examId };
    });
  }

  async deleteParentBroadcast(tenant: TenantContext, broadcastId: string, actor?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({ id: parentBroadcasts.id, sentByUserId: parentBroadcasts.sentByUserId })
        .from(parentBroadcasts)
        .where(eq(parentBroadcasts.id, broadcastId))
        .limit(1);
      if (!existing) throw new NotFoundError('Broadcast not found');

      if (actor) {
        const isPrivileged = hasAnyPermission(
          actor.effectiveRoles,
          ['school:master:manage', 'school:teachers:manage'],
          actor.departmentPermissions ?? [],
        );
        if (!isPrivileged && existing.sentByUserId !== actor.userId) {
          throw new ForbiddenError('You can only delete your own broadcasts');
        }
      }

      await db.delete(parentBroadcasts).where(eq(parentBroadcasts.id, broadcastId));
      return { deleted: true as const, id: broadcastId };
    });
  }

  async deleteBehaviorRating(tenant: TenantContext, ratingId: string, actor?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({ id: behaviorRatings.id, ratedByUserId: behaviorRatings.ratedByUserId })
        .from(behaviorRatings)
        .where(eq(behaviorRatings.id, ratingId))
        .limit(1);
      if (!existing) throw new NotFoundError('Behavior rating not found');

      if (actor) {
        const isPrivileged = hasAnyPermission(
          actor.effectiveRoles,
          ['school:master:manage', 'school:teachers:manage'],
          actor.departmentPermissions ?? [],
        );
        if (!isPrivileged && existing.ratedByUserId !== actor.userId) {
          throw new ForbiddenError('You can only delete behavior ratings that you created');
        }
      }

      await db.delete(behaviorRatings).where(eq(behaviorRatings.id, ratingId));
      return { deleted: true as const, id: ratingId };
    });
  }

  async enterBulkMarks(
    tenant: TenantContext,
    examId: string,
    input: BulkMarksEntryInput,
    actor: TeachersActor,
  ): Promise<BulkMarksResult> {
    return withTenantDb(tenant.schemaName, async (db) => {
      // The lock keeps sections and publish state fixed while marks are written.
      const exam = await this.requireExam(db, examId, { lock: true });
      const [, , sections] = await Promise.all([
        requireExamEdit(db, actor, exam),
        this.requireStudentsOfExam(
          db,
          exam,
          input.entries.map((e) => e.studentId),
        ),
        this.listSections(db, examId),
      ]);
      if (exam.marksPublishedAt && input.clearStudentIds.length > 0) {
        throw new ConflictError('Marks are published. Unpublish them before removing a student.');
      }
      const now = new Date();
      const result: BulkMarksResult = {
        examId,
        totalEntered: input.entries.length,
        absentCount: 0,
        clearedCount: 0,
        bucketCounts: { weak: 0, average: 0, good: 0, high: 0 },
        weakStudentIds: [],
        highStudentIds: [],
      };

      const rows = input.entries.map((entry) => {
        const base = {
          examId,
          studentId: entry.studentId,
          isAbsent: entry.isAbsent,
          remarks: entry.remarks ?? null,
          enteredByUserId: actor.userId,
          updatedAt: now,
        };
        if (entry.isAbsent) {
          result.absentCount += 1;
          return { ...base, marksObtained: 0, percentage: 0, bucket: 'absent' as MarkBucket };
        }
        const marksObtained = this.resolveTotal(sections, entry);
        const { percentage, bucket } = computePercentageAndBucket(marksObtained, exam.maxMarks);
        result.bucketCounts[bucket] += 1;
        if (bucket === 'weak') result.weakStudentIds.push(entry.studentId);
        if (bucket === 'high') result.highStudentIds.push(entry.studentId);
        return { ...base, marksObtained, percentage, bucket: bucket as MarkBucket };
      });

      if (rows.length > 0) {
        const saved = await db
          .insert(examMarks)
          .values(rows)
          .onConflictDoUpdate({
            target: [examMarks.examId, examMarks.studentId],
            set: {
              marksObtained: sql`excluded.marks_obtained`,
              percentage: sql`excluded.percentage`,
              bucket: sql`excluded.bucket`,
              isAbsent: sql`excluded.is_absent`,
              remarks: sql`excluded.remarks`,
              enteredByUserId: sql`excluded.entered_by_user_id`,
              updatedAt: now,
            },
          })
          .returning({ id: examMarks.id, studentId: examMarks.studentId });
        const markIds = new Map(saved.map((row) => [row.studentId, row.id]));

        const sectionRows = input.entries.flatMap((entry) =>
          entry.isAbsent
            ? []
            : (entry.sectionMarks ?? []).map((mark) => ({
                examMarkId: markIds.get(entry.studentId)!,
                sectionId: mark.sectionId,
                marksObtained: mark.marksObtained,
              })),
        );
        // Students with section marks are overwritten and the others are emptied, so the two never touch the same rows.
        const filled = new Set(sectionRows.map((row) => row.examMarkId));
        const emptied = [...markIds.values()].filter((id) => !filled.has(id));
        await Promise.all([
          sectionRows.length > 0
            ? db
                .insert(examSectionMarks)
                .values(sectionRows)
                .onConflictDoUpdate({
                  target: [examSectionMarks.examMarkId, examSectionMarks.sectionId],
                  set: { marksObtained: sql`excluded.marks_obtained` },
                })
            : undefined,
          emptied.length > 0
            ? db.delete(examSectionMarks).where(inArray(examSectionMarks.examMarkId, emptied))
            : undefined,
        ]);
      }

      if (input.clearStudentIds.length > 0) {
        const cleared = await db
          .delete(examMarks)
          .where(
            and(eq(examMarks.examId, examId), inArray(examMarks.studentId, input.clearStudentIds)),
          )
          .returning({ id: examMarks.id });
        result.clearedCount = cleared.length;
      }

      await this.auditExam(db, actor, 'exam_marks.saved', examId, {
        studentIds: input.entries.map((e) => e.studentId),
        clearedStudentIds: input.clearStudentIds,
        published: exam.marksPublishedAt !== null,
      });
      return result;
    });
  }

  async getExamMarksSheet(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<ExamMarksSheet> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId);
      const namesQuery = db
        .select({
          gradeName: classes.gradeName,
          section: classes.section,
          subjectName: subjects.name,
        })
        .from(classes)
        .innerJoin(subjects, eq(subjects.id, exam.subjectId))
        .where(eq(classes.id, exam.classId));
      const sectionMarksQuery = db
        .select({
          examMarkId: examSectionMarks.examMarkId,
          sectionId: examSectionMarks.sectionId,
          marksObtained: examSectionMarks.marksObtained,
        })
        .from(examSectionMarks)
        .innerJoin(examSections, eq(examSectionMarks.sectionId, examSections.id))
        .where(eq(examSections.examId, examId))
        .orderBy(asc(examSections.position));

      // Current class members, plus anyone who has since left but already has marks.
      const rowsQuery = db
        .select({
          studentId: students.id,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          mark: examMarks,
        })
        .from(students)
        .leftJoin(
          examMarks,
          and(eq(examMarks.studentId, students.id), eq(examMarks.examId, examId)),
        )
        .where(
          or(
            and(eq(students.classId, exam.classId), eq(students.status, 'active')),
            eq(examMarks.examId, examId),
          ),
        );

      const [access, [names], sections, sectionMarks, rows] = await Promise.all([
        getExamAccess(db, actor, exam),
        namesQuery,
        this.listSections(db, examId),
        sectionMarksQuery,
        rowsQuery,
      ]);
      if (!access.canView) {
        throw new ForbiddenError('You can only open marks for a class and subject you teach');
      }

      // Roll numbers are text, so "2" is put before "10" here rather than in SQL. Blanks go last.
      rows.sort((a, b) => {
        if (!a.rollNumber !== !b.rollNumber) return a.rollNumber ? -1 : 1;
        return (
          (a.rollNumber ?? '').localeCompare(b.rollNumber ?? '', 'en', { numeric: true }) ||
          a.fullName.localeCompare(b.fullName)
        );
      });

      return {
        exam: {
          id: exam.id,
          title: exam.title,
          examType: exam.examType,
          examDate: exam.examDate,
          maxMarks: exam.maxMarks,
          classId: exam.classId,
          className: names ? `${names.gradeName}-${names.section}` : '',
          subjectId: exam.subjectId,
          subjectName: names?.subjectName ?? '',
          marksPublishedAt: exam.marksPublishedAt?.toISOString() ?? null,
        },
        canEdit: access.canEdit,
        sections: sections.map(toSectionView),
        students: rows.map(({ mark, ...student }) => ({
          ...student,
          mark: mark && {
            marksObtained: mark.marksObtained,
            percentage: mark.percentage,
            bucket: mark.bucket as MarkBucket,
            isAbsent: mark.isAbsent,
            remarks: mark.remarks,
            sectionMarks: sectionMarks
              .filter((s) => s.examMarkId === mark.id)
              .map(({ sectionId, marksObtained }) => ({ sectionId, marksObtained })),
          },
        })),
      };
    });
  }

  async setExamSections(
    tenant: TenantContext,
    examId: string,
    input: SetExamSectionsInput,
    actor: TeachersActor,
  ): Promise<ExamSectionView[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId, { lock: true });
      await requireExamEdit(db, actor, exam);
      if (exam.marksPublishedAt) {
        throw new ConflictError('Marks are published. Unpublish them before changing the sections.');
      }
      const total = sectionsTotal(input.sections);
      if (input.sections.length > 0 && total !== exam.maxMarks) {
        throw new BadRequestError(
          `Sections add up to ${total} marks, but the exam is out of ${exam.maxMarks}`,
        );
      }

      const entered = await this.countMarks(db, examId);
      if (entered > 0) {
        if (!input.clearMarks) {
          throw new ConflictError(
            `Marks are already entered for ${entered} student(s). Changing the sections removes them.`,
          );
        }
        await db.delete(examMarks).where(eq(examMarks.examId, examId));
      }
      await db.delete(examSections).where(eq(examSections.examId, examId));
      const created = await this.insertSections(db, examId, input.sections);
      await this.auditExam(db, actor, 'exam_sections.changed', examId, {
        sections: input.sections,
        clearedMarks: entered,
      });
      return created.map(toSectionView);
    });
  }

  async publishExamMarks(
    tenant: TenantContext,
    examId: string,
    input: PublishMarksInput,
    actor: TeachersActor,
  ): Promise<PublishMarksResult> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId, { lock: true });
      await requireExamEdit(db, actor, exam);
      if (exam.marksPublishedAt) {
        return { examId, marksPublishedAt: exam.marksPublishedAt.toISOString() };
      }
      if ((await this.countMarks(db, examId)) === 0) {
        throw new BadRequestError('Enter marks before publishing');
      }
      const [missing] = await db
        .select({ total: count() })
        .from(students)
        .leftJoin(
          examMarks,
          and(eq(examMarks.studentId, students.id), eq(examMarks.examId, examId)),
        )
        .where(
          and(
            eq(students.classId, exam.classId),
            eq(students.status, 'active'),
            isNull(examMarks.id),
          ),
        );
      const missingCount = Number(missing?.total ?? 0);
      if (missingCount > 0 && !input.allowMissing) {
        throw new ConflictError(`${missingCount} student(s) have no marks yet`);
      }

      const now = new Date();
      await db
        .update(exams)
        .set({ marksPublishedAt: now, marksPublishedByUserId: actor.userId })
        .where(eq(exams.id, examId));
      await this.auditExam(db, actor, 'exam_marks.published', examId, { missingCount });
      return { examId, marksPublishedAt: now.toISOString() };
    });
  }

  async unpublishExamMarks(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<PublishMarksResult> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId, { lock: true });
      await requireExamEdit(db, actor, exam);
      if (exam.marksPublishedAt) {
        await db
          .update(exams)
          .set({ marksPublishedAt: null, marksPublishedByUserId: null })
          .where(eq(exams.id, examId));
        await this.auditExam(db, actor, 'exam_marks.unpublished', examId, {});
      }
      return { examId, marksPublishedAt: null };
    });
  }

  async getClassAnalytics(
    tenant: TenantContext,
    target: { classId: string; subjectId: string },
    actor: TeachersActor,
  ): Promise<ClassAnalytics> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [access, analytics] = await Promise.all([
        getExamAccess(db, actor, target),
        buildClassAnalytics(db, target),
      ]);
      if (!access.canView) {
        throw new ForbiddenError('You can only view analytics for a class and subject you teach');
      }
      return analytics;
    });
  }

  /** The student, when this member of staff may see their records. */
  private async requireStudentView(db: TenantDb, studentId: string, actor: TeachersActor) {
    const [student] = await db
      .select({
        id: students.id,
        classId: students.classId,
        teaches: sql<boolean>`${teachesClass(db, actor.userId, students.classId)}`,
      })
      .from(students)
      .where(eq(students.id, studentId))
      .limit(1);
    if (!student) throw new NotFoundError('Student not found');
    if (!viewsAllExams(actor) && !student.teaches) {
      throw new ForbiddenError('You can only view students in a class you teach');
    }
    return student;
  }

  async getStudentProgressForStaff(
    tenant: TenantContext,
    studentId: string,
    actor: TeachersActor,
  ): Promise<StudentProgressView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [, progress] = await Promise.all([
        this.requireStudentView(db, studentId, actor),
        buildStudentProgress(db, studentId, { publishedOnly: false }),
      ]);
      return progress;
    });
  }

  async getStudentAttendanceForStaff(
    tenant: TenantContext,
    studentId: string,
    actor: TeachersActor,
  ): Promise<AttendanceSummary> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const recent = db
        .select({ status: attendanceRecords.status })
        .from(attendanceRecords)
        .where(eq(attendanceRecords.studentId, studentId))
        .orderBy(desc(attendanceRecords.attendanceDate))
        .limit(ATTENDANCE_SUMMARY_DAYS);
      const [rows] = await Promise.all([recent, this.requireStudentView(db, studentId, actor)]);
      return summarizeAttendance(rows);
    });
  }

  async getExamBucketing(
    tenant: TenantContext,
    examId: string,
    actor: TeachersActor,
  ): Promise<ExamBucketingReport> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const exam = await this.requireExam(db, examId);
      if (!(await getExamAccess(db, actor, exam)).canView) {
        throw new ForbiddenError('You can only open marks for a class and subject you teach');
      }

      const rows = await db
        .select({
          studentId: examMarks.studentId,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          marksObtained: examMarks.marksObtained,
          percentage: examMarks.percentage,
          bucket: examMarks.bucket,
        })
        .from(examMarks)
        .innerJoin(students, eq(examMarks.studentId, students.id))
        .where(eq(examMarks.examId, examId))
        .orderBy(desc(examMarks.percentage));

      const buckets: ExamBucketingReport['buckets'] = { weak: [], average: [], good: [], high: [] };
      const appeared = rows.filter((row) => row.bucket !== 'absent');
      for (const { bucket, ...student } of appeared) {
        buckets[bucket as PerformanceBucket].push(student);
      }
      const totalPct = appeared.reduce((sum, row) => sum + row.percentage, 0);

      return {
        exam: {
          id: exam.id,
          title: exam.title,
          examType: exam.examType,
          examDate: exam.examDate,
          maxMarks: exam.maxMarks,
          chapterTopic: exam.chapterTopic,
        },
        stats: {
          totalStudents: rows.length,
          absentCount: rows.length - appeared.length,
          averagePercentage:
            appeared.length > 0 ? Math.round((totalPct / appeared.length) * 100) / 100 : 0,
          // Sorted by percentage, highest first.
          highestMarks: appeared[0]?.marksObtained ?? 0,
          lowestMarks: appeared.at(-1)?.marksObtained ?? 0,
        },
        buckets,
      };
    });
  }

  // --- Exam helpers ---

  private async requireExam(
    db: TenantDb,
    examId: string,
    options: { lock?: boolean } = {},
  ): Promise<ExamRow> {
    const query = db.select().from(exams).where(eq(exams.id, examId)).limit(1);
    const [exam] = options.lock ? await query.for('update') : await query;
    if (!exam) throw new NotFoundError('Exam not found');
    return exam;
  }

  private async listSections(db: TenantDb, examId: string): Promise<ExamSectionRow[]> {
    return db
      .select()
      .from(examSections)
      .where(eq(examSections.examId, examId))
      .orderBy(asc(examSections.position));
  }

  private async insertSections(
    db: TenantDb,
    examId: string,
    sections: readonly ExamSectionInput[],
  ): Promise<ExamSectionRow[]> {
    if (sections.length === 0) return [];
    return db
      .insert(examSections)
      .values(sections.map((section, position) => ({ ...section, examId, position })))
      .returning();
  }

  private async countMarks(db: TenantDb, examId: string): Promise<number> {
    const [row] = await db
      .select({ total: count() })
      .from(examMarks)
      .where(eq(examMarks.examId, examId));
    return Number(row?.total ?? 0);
  }

  /** Everyone marked must be in the exam's class, or already have marks from when they were. */
  private async requireStudentsOfExam(
    db: TenantDb,
    exam: ExamRow,
    studentIds: string[],
  ): Promise<void> {
    if (studentIds.length === 0) return;
    const [found] = await db
      .select({ total: count() })
      .from(students)
      .leftJoin(
        examMarks,
        and(eq(examMarks.studentId, students.id), eq(examMarks.examId, exam.id)),
      )
      .where(
        and(
          inArray(students.id, studentIds),
          or(eq(students.classId, exam.classId), eq(examMarks.examId, exam.id)),
        ),
      );
    if (Number(found?.total ?? 0) !== studentIds.length) {
      throw new BadRequestError("Some students are not in this exam's class");
    }
  }

  /** The student's total: added up from sections when the exam has them, otherwise as entered. */
  private resolveTotal(
    sections: readonly ExamSectionRow[],
    entry: BulkMarksEntryInput['entries'][number],
  ): number {
    const given = entry.sectionMarks ?? [];
    if (sections.length === 0) {
      if (given.length > 0) throw new BadRequestError('This exam has no sections');
      if (entry.marksObtained === undefined) {
        throw new BadRequestError('Enter marks for every student, or mark them absent');
      }
      return entry.marksObtained;
    }

    const bySection = new Map(given.map((mark) => [mark.sectionId, mark.marksObtained]));
    if (given.length !== sections.length || !sections.every((s) => bySection.has(s.id))) {
      throw new BadRequestError('Enter marks for every section of this exam');
    }
    let total = 0;
    for (const section of sections) {
      const marks = bySection.get(section.id)!;
      const max = section.marksPerQuestion * section.questionCount;
      if (marks > max) {
        throw new BadRequestError(`${section.label} marks cannot be more than ${max}`);
      }
      total += marks;
    }
    return total;
  }

  /** Keeps saved percentages and groups right when the exam's total changes. */
  private async changeMaxMarks(db: TenantDb, examId: string, maxMarks: number): Promise<void> {
    const sections = await this.listSections(db, examId);
    if (sections.length > 0) {
      throw new BadRequestError(
        `The sections add up to ${sectionsTotal(sections)} marks. Remove them before changing the total.`,
      );
    }
    const saved = await db
      .select({ id: examMarks.id, marksObtained: examMarks.marksObtained })
      .from(examMarks)
      .where(and(eq(examMarks.examId, examId), eq(examMarks.isAbsent, false)));
    const highest = Math.max(0, ...saved.map((row) => row.marksObtained));
    if (highest > maxMarks) {
      throw new BadRequestError(`A student already has ${highest} marks in this exam`);
    }
    await Promise.all(
      saved.map((row) =>
        db
          .update(examMarks)
          .set(computePercentageAndBucket(row.marksObtained, maxMarks))
          .where(eq(examMarks.id, row.id)),
      ),
    );
  }

  private async auditExam(
    db: TenantDb,
    actor: TeachersActor,
    action: string,
    examId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await db.insert(tenantAuditLogs).values({
      actorId: actor.userId,
      actorRole: actor.effectiveRoles[0] ?? 'STAFF',
      action,
      entityType: 'exam',
      entityId: examId,
      metadata,
    });
  }

  /** Routed to this teacher, or about a class and subject they teach now. */
  private isOwnDoubt(db: TenantDb, actor: TeachersActor) {
    return or(
      inArray(
        doubtTickets.assignedStaffId,
        db
          .select({ id: staffProfiles.id })
          .from(staffProfiles)
          .where(and(eq(staffProfiles.authUserId, actor.userId), eq(staffProfiles.isActive, true))),
      ),
      isSubjectTeacherOf(db, actor.userId, doubtTickets.classId, doubtTickets.subjectId),
    );
  }

  async listDoubtQueue(tenant: TenantContext, query: ListDoubtsQuery, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (!managesAllDoubts(actor)) conditions.push(this.isOwnDoubt(db, actor));
      if (query.subjectId) conditions.push(eq(doubtTickets.subjectId, query.subjectId));
      if (query.classId) conditions.push(eq(doubtTickets.classId, query.classId));
      if (query.status) conditions.push(eq(doubtTickets.status, query.status));
      const rows = await db
        .select({
          ticket: doubtTickets,
          studentName: students.fullName,
          subjectName: subjects.name,
        })
        .from(doubtTickets)
        .leftJoin(students, eq(doubtTickets.studentId, students.id))
        .leftJoin(subjects, eq(doubtTickets.subjectId, subjects.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(doubtTickets.status), desc(doubtTickets.createdAt))
        .limit(100);
      return rows.map((r) => ({
        ...r.ticket,
        studentName: r.studentName ?? undefined,
        subjectName: r.subjectName ?? undefined,
      }));
    });
  }

  async resolveDoubtTicket(
    tenant: TenantContext,
    ticketId: string,
    input: ResolveDoubtInput,
    actor: TeachersActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const now = new Date();
      const [updated] = await db
        .update(doubtTickets)
        .set({
          status: 'resolved',
          answer: input.answer,
          resolvedByUserId: actor.userId,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(doubtTickets.id, ticketId),
            managesAllDoubts(actor) ? undefined : this.isOwnDoubt(db, actor),
          ),
        )
        .returning();

      if (!updated) {
        throw new NotFoundError('Doubt ticket not found');
      }
      return updated;
    });
  }

  async getSyllabusProgress(
    tenant: TenantContext,
    classId: string,
    subjectId: string,
  ): Promise<SyllabusProgressReport> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const topics = await db
        .select()
        .from(syllabusTopics)
        .where(and(eq(syllabusTopics.classId, classId), eq(syllabusTopics.subjectId, subjectId)))
        .orderBy(asc(syllabusTopics.chapterNumber));

      const completedTopics = topics.filter((t) => t.status === 'completed').length;
      const inProgressTopics = topics.filter((t) => t.status === 'in_progress').length;
      const pendingTopics = topics.filter((t) => t.status === 'pending').length;

      return {
        totalTopics: topics.length,
        completedTopics,
        inProgressTopics,
        pendingTopics,
        completionPercentage:
          topics.length > 0 ? Math.round((completedTopics / topics.length) * 10000) / 100 : 0,
        topics,
      };
    });
  }

  async createSyllabusTopic(
    tenant: TenantContext,
    input: CreateSyllabusTopicInput,
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(syllabusTopics)
        .values({
          academicYearId: input.academicYearId,
          classId: input.classId,
          subjectId: input.subjectId,
          chapterNumber: input.chapterNumber,
          title: input.title,
          description: input.description ?? null,
          targetDate: input.targetDate ?? null,
          updatedByUserId: actorUserId,
        })
        .returning();
      return created!;
    });
  }

  async updateSyllabusTopic(
    tenant: TenantContext,
    topicId: string,
    input: UpdateSyllabusTopicInput,
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const now = new Date();
      const [updated] = await db
        .update(syllabusTopics)
        .set({
          status: input.status,
          ...(input.targetDate !== undefined ? { targetDate: input.targetDate } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          completedAt: input.status === 'completed' ? now : null,
          updatedByUserId: actorUserId,
          updatedAt: now,
        })
        .where(eq(syllabusTopics.id, topicId))
        .returning();

      if (!updated) {
        throw new NotFoundError('Syllabus topic not found');
      }
      return updated;
    });
  }

  async deleteSyllabusTopic(tenant: TenantContext, topicId: string, actor?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({ id: syllabusTopics.id, updatedByUserId: syllabusTopics.updatedByUserId })
        .from(syllabusTopics)
        .where(eq(syllabusTopics.id, topicId))
        .limit(1);
      if (!existing) throw new NotFoundError('Syllabus topic not found');

      if (actor) {
        const isPrivileged = hasAnyPermission(
          actor.effectiveRoles,
          ['school:master:manage', 'school:academics:manage'],
          actor.departmentPermissions ?? [],
        );
        if (!isPrivileged && existing.updatedByUserId !== actor.userId) {
          throw new ForbiddenError('You can only delete syllabus topics that you created');
        }
      }

      await db.delete(syllabusTopics).where(eq(syllabusTopics.id, topicId));
      return { deleted: true as const, id: topicId };
    });
  }
}
