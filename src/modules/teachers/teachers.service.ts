import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  attendanceRecords,
  behaviorRatings,
  doubtTickets,
  examMarks,
  exams,
  parentBroadcasts,
  ptaAppointments,
  students,
  subjects,
  syllabusTopics,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { hasAnyPermission, type DepartmentKey, type Role } from '../../auth/roles.js';
import { computePercentageAndBucket, type PerformanceBucket } from './bucketing.js';
import type {
  BulkAttendanceInput,
  BulkMarksEntryInput,
  CreateBehaviorRatingInput,
  CreateBroadcastInput,
  CreateExamInput,
  CreateSyllabusTopicInput,
  ListDoubtsQuery,
  ResolveDoubtInput,
  UpdateExamInput,
  UpdatePtaAppointmentInput,
  UpdateSyllabusTopicInput,
} from './teachers.schemas.js';

export interface TeachersActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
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
  bucketCounts: Record<PerformanceBucket, number>;
  weakStudentIds: string[];
  highStudentIds: string[];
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
    totalStudents: number;
    averagePercentage: number;
    highestMarks: number;
    lowestMarks: number;
  };
  buckets: {
    weak: Array<{
      studentId: string;
      fullName: string;
      rollNumber: string | null;
      marksObtained: number;
      percentage: number;
    }>;
    average: Array<{
      studentId: string;
      fullName: string;
      rollNumber: string | null;
      marksObtained: number;
      percentage: number;
    }>;
    high: Array<{
      studentId: string;
      fullName: string;
      rollNumber: string | null;
      marksObtained: number;
      percentage: number;
    }>;
  };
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
    actorUserId: string,
  ): Promise<BulkAttendanceSummary>;
  getClassAttendance(
    tenant: TenantContext,
    classId: string,
    date: string,
  ): Promise<Array<typeof attendanceRecords.$inferSelect>>;
  createParentBroadcast(
    tenant: TenantContext,
    input: CreateBroadcastInput,
    actorUserId: string,
  ): Promise<typeof parentBroadcasts.$inferSelect>;
  listClassBroadcasts(
    tenant: TenantContext,
    classId: string,
  ): Promise<Array<typeof parentBroadcasts.$inferSelect>>;
  deleteParentBroadcast(
    tenant: TenantContext,
    broadcastId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
  createBehaviorRating(
    tenant: TenantContext,
    input: CreateBehaviorRatingInput,
    actorUserId: string,
  ): Promise<typeof behaviorRatings.$inferSelect>;
  listStudentBehaviorRatings(
    tenant: TenantContext,
    studentId: string,
  ): Promise<Array<typeof behaviorRatings.$inferSelect>>;
  deleteBehaviorRating(
    tenant: TenantContext,
    ratingId: string,
    actor?: TeachersActor,
  ): Promise<{ deleted: true; id: string }>;
  listPtaAppointments(
    tenant: TenantContext,
    filters: { classId?: string; status?: string },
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
  ): Promise<typeof ptaAppointments.$inferSelect>;

  // Tier 3B: Subject Teacher & Exam Coordinator
  createExam(
    tenant: TenantContext,
    input: CreateExamInput,
    actorUserId: string,
  ): Promise<typeof exams.$inferSelect>;
  listExams(
    tenant: TenantContext,
    filters: { classId?: string; subjectId?: string; examType?: string },
  ): Promise<Array<typeof exams.$inferSelect>>;
  updateExam(
    tenant: TenantContext,
    examId: string,
    input: UpdateExamInput,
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
    actorUserId: string,
  ): Promise<BulkMarksResult>;
  getExamBucketing(tenant: TenantContext, examId: string): Promise<ExamBucketingReport>;
  listDoubtQueue(
    tenant: TenantContext,
    query: ListDoubtsQuery,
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
    actorUserId: string,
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

export class PgTeachersService implements TeachersService {
  async markBulkAttendance(
    tenant: TenantContext,
    input: BulkAttendanceInput,
    actorUserId: string,
  ): Promise<BulkAttendanceSummary> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const now = new Date();
      let presentCount = 0;
      let absentCount = 0;
      let lateCount = 0;
      let excusedCount = 0;
      const absentStudentIds: string[] = [];

      for (const entry of input.entries) {
        await db
          .insert(attendanceRecords)
          .values({
            classId: input.classId,
            studentId: entry.studentId,
            attendanceDate: input.attendanceDate,
            status: entry.status,
            remarks: entry.remarks ?? null,
            markedByUserId: actorUserId,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [attendanceRecords.studentId, attendanceRecords.attendanceDate],
            set: {
              status: sql`excluded.status`,
              remarks: sql`excluded.remarks`,
              markedByUserId: sql`excluded.marked_by_user_id`,
              updatedAt: now,
            },
          });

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

  async getClassAttendance(tenant: TenantContext, classId: string, date: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.classId, classId),
            eq(attendanceRecords.attendanceDate, date),
          ),
        ),
    );
  }

  async createParentBroadcast(
    tenant: TenantContext,
    input: CreateBroadcastInput,
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(parentBroadcasts)
        .values({
          classId: input.classId,
          title: input.title,
          message: input.message,
          dueDate: input.dueDate ?? null,
          sentByUserId: actorUserId,
        })
        .returning();
      return created!;
    });
  }

  async listClassBroadcasts(tenant: TenantContext, classId: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(parentBroadcasts)
        .where(eq(parentBroadcasts.classId, classId))
        .orderBy(desc(parentBroadcasts.createdAt))
        .limit(50),
    );
  }

  async createBehaviorRating(
    tenant: TenantContext,
    input: CreateBehaviorRatingInput,
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(behaviorRatings)
        .values({
          studentId: input.studentId,
          classId: input.classId,
          category: input.category,
          rating: input.rating,
          notes: input.notes ?? null,
          ratedByUserId: actorUserId,
          ratedOn: input.ratedOn,
        })
        .returning();
      return created!;
    });
  }

  async listStudentBehaviorRatings(tenant: TenantContext, studentId: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(behaviorRatings)
        .where(eq(behaviorRatings.studentId, studentId))
        .orderBy(desc(behaviorRatings.ratedOn), desc(behaviorRatings.createdAt))
        .limit(50),
    );
  }

  async listPtaAppointments(
    tenant: TenantContext,
    filters: { classId?: string; status?: string },
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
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
        .where(conditions.length > 0 ? and(...conditions) : undefined)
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
        .where(eq(ptaAppointments.id, appointmentId))
        .returning();

      if (!updated) {
        throw new NotFoundError('PTA appointment not found');
      }
      return updated;
    });
  }

  async createExam(tenant: TenantContext, input: CreateExamInput, actorUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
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
          createdByUserId: actorUserId,
        })
        .returning();
      return created!;
    });
  }

  async listExams(
    tenant: TenantContext,
    filters: { classId?: string; subjectId?: string; examType?: string },
  ) {
    return withTenantDb(tenant.schemaName, (db) => {
      const conditions = [];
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

  async updateExam(tenant: TenantContext, examId: string, input: UpdateExamInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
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
    actorUserId: string,
  ): Promise<BulkMarksResult> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [exam] = await db
        .select()
        .from(exams)
        .where(eq(exams.id, examId))
        .limit(1);

      if (!exam) {
        throw new NotFoundError('Exam not found');
      }

      const now = new Date();
      const bucketCounts: Record<PerformanceBucket, number> = {
        weak: 0,
        average: 0,
        high: 0,
      };
      const weakStudentIds: string[] = [];
      const highStudentIds: string[] = [];

      for (const entry of input.entries) {
        const effectiveMarks = entry.isAbsent ? 0 : entry.marksObtained;
        const { percentage, bucket } = computePercentageAndBucket(effectiveMarks, exam.maxMarks);

        await db
          .insert(examMarks)
          .values({
            examId,
            studentId: entry.studentId,
            marksObtained: effectiveMarks,
            percentage,
            bucket,
            isAbsent: entry.isAbsent,
            remarks: entry.remarks ?? null,
            enteredByUserId: actorUserId,
            updatedAt: now,
          })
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
          });

        bucketCounts[bucket] += 1;
        if (bucket === 'weak') weakStudentIds.push(entry.studentId);
        if (bucket === 'high') highStudentIds.push(entry.studentId);
      }

      return {
        examId,
        totalEntered: input.entries.length,
        bucketCounts,
        weakStudentIds,
        highStudentIds,
      };
    });
  }

  async getExamBucketing(tenant: TenantContext, examId: string): Promise<ExamBucketingReport> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [exam] = await db.select().from(exams).where(eq(exams.id, examId)).limit(1);
      if (!exam) {
        throw new NotFoundError('Exam not found');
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

      const buckets: ExamBucketingReport['buckets'] = { weak: [], average: [], high: [] };
      let totalPct = 0;
      let highest = 0;
      let lowest = rows.length > 0 ? Number.POSITIVE_INFINITY : 0;

      for (const row of rows) {
        const item = {
          studentId: row.studentId,
          fullName: row.fullName,
          rollNumber: row.rollNumber,
          marksObtained: row.marksObtained,
          percentage: row.percentage,
        };
        if (row.bucket === 'weak') buckets.weak.push(item);
        else if (row.bucket === 'high') buckets.high.push(item);
        else buckets.average.push(item);

        totalPct += row.percentage;
        if (row.marksObtained > highest) highest = row.marksObtained;
        if (row.marksObtained < lowest) lowest = row.marksObtained;
      }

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
          averagePercentage: rows.length > 0 ? Math.round((totalPct / rows.length) * 100) / 100 : 0,
          highestMarks: highest,
          lowestMarks: lowest,
        },
        buckets,
      };
    });
  }

  async listDoubtQueue(tenant: TenantContext, query: ListDoubtsQuery) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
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
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const now = new Date();
      const [updated] = await db
        .update(doubtTickets)
        .set({
          status: 'resolved',
          answer: input.answer,
          resolvedByUserId: actorUserId,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(eq(doubtTickets.id, ticketId))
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
