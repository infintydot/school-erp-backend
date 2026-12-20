import crypto from 'node:crypto';
import { and, asc, count, desc, eq, exists, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { hasPermission, type Role } from '../../auth/roles.js';
import {
  classes,
  homeworkAssignments,
  homeworkSubmissionFiles,
  homeworkSubmissions,
  homeworkSubmissionVersions,
  staffProfiles,
  students,
  subjects,
  subjectTeacherAssignments,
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
import type { ObjectStorageService, UploadObjectResult } from '../../lib/storage.js';
import { inferAndValidateDocumentType } from '../../lib/upload-validation.js';
import {
  MAX_HOMEWORK_FILES,
  type CreateHomeworkInput,
  type ListHomeworkQuery,
  type ReviewSubmissionInput,
  type SubmitHomeworkInput,
} from './homework.schemas.js';

type HomeworkRow = typeof homeworkAssignments.$inferSelect;
type SubmissionRow = typeof homeworkSubmissions.$inferSelect;
type FileRow = typeof homeworkSubmissionFiles.$inferSelect;

export interface HomeworkActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

export interface HomeworkUpload {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}

export type SubmissionStatus = 'submitted' | 'late' | 'reviewed' | 'returned';

export interface HomeworkFileView {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface HomeworkAttemptView {
  attemptNumber: number;
  status: SubmissionStatus;
  isLate: boolean;
  submissionText: string | null;
  attachmentUrl: string | null;
  submittedAt: string;
  teacherFeedback: string | null;
  reviewedAt: string | null;
  files: HomeworkFileView[];
}

export interface HomeworkSubmissionView extends HomeworkAttemptView {
  id: string;
  homeworkId: string;
  marksObtained: number | null;
  /** Newest first. */
  previousAttempts: HomeworkAttemptView[];
}

export interface StudentHomeworkFeed {
  /** Work the student still has to act on: never submitted, or returned for correction. */
  pendingCount: number;
  overdueCount: number;
  items: Array<{
    id: string;
    subjectId: string;
    subjectName: string;
    title: string;
    description: string;
    attachmentUrl: string | null;
    dueDate: string;
    maxMarks: number | null;
    submissionStatus: 'pending' | SubmissionStatus;
    isOverdue: boolean;
    isLate: boolean;
    submittedAt: string | null;
    marksObtained: number | null;
    teacherFeedback: string | null;
  }>;
}

export interface HomeworkTarget {
  classId: string;
  gradeName: string;
  section: string;
  subjectId: string;
  subjectName: string;
}

export interface HomeworkSummary extends HomeworkTarget {
  id: string;
  title: string;
  description: string;
  attachmentUrl: string | null;
  dueDate: string;
  maxMarks: number | null;
  createdAt: string;
}

export interface TeacherHomeworkItem extends HomeworkSummary {
  classSize: number;
  submittedCount: number;
  toReviewCount: number;
  reviewedCount: number;
  returnedCount: number;
}

export interface TeacherHomeworkDetail {
  homework: HomeworkSummary;
  isPastDue: boolean;
  canReview: boolean;
  students: Array<{
    studentId: string;
    fullName: string;
    rollNumber: string | null;
    submissionId: string | null;
    status: 'missing' | SubmissionStatus;
    isLate: boolean;
    attemptNumber: number | null;
    submittedAt: string | null;
    marksObtained: number | null;
  }>;
}

export interface HomeworkFileUrl {
  id: string;
  fileName: string;
  contentType: string;
  url: string;
  expiresInSeconds: number;
}

export interface HomeworkService {
  // Student
  getStudentFeed(tenant: TenantContext, studentUserId: string): Promise<StudentHomeworkFeed>;
  getStudentSubmission(
    tenant: TenantContext,
    studentUserId: string,
    homeworkId: string,
  ): Promise<HomeworkSubmissionView | null>;
  submit(
    tenant: TenantContext,
    studentUserId: string,
    homeworkId: string,
    input: SubmitHomeworkInput,
    uploads: readonly HomeworkUpload[],
  ): Promise<HomeworkSubmissionView>;
  getStudentFileUrl(
    tenant: TenantContext,
    studentUserId: string,
    fileId: string,
  ): Promise<HomeworkFileUrl>;

  // Teacher / Admin
  listTargets(tenant: TenantContext, actor: HomeworkActor): Promise<HomeworkTarget[]>;
  listHomework(
    tenant: TenantContext,
    query: ListHomeworkQuery,
    actor: HomeworkActor,
  ): Promise<{ items: TeacherHomeworkItem[]; total: number; page: number; pageSize: number }>;
  getHomework(
    tenant: TenantContext,
    homeworkId: string,
    actor: HomeworkActor,
  ): Promise<TeacherHomeworkDetail>;
  getSubmission(
    tenant: TenantContext,
    homeworkId: string,
    submissionId: string,
    actor: HomeworkActor,
  ): Promise<HomeworkSubmissionView>;
  createHomework(
    tenant: TenantContext,
    input: CreateHomeworkInput,
    actor: HomeworkActor,
  ): Promise<HomeworkRow>;
  deleteHomework(
    tenant: TenantContext,
    homeworkId: string,
    actor: HomeworkActor,
  ): Promise<{ deleted: true; id: string }>;
  reviewSubmission(
    tenant: TenantContext,
    homeworkId: string,
    submissionId: string,
    input: ReviewSubmissionInput,
    actor: HomeworkActor,
  ): Promise<HomeworkSubmissionView>;
  getTeacherFileUrl(
    tenant: TenantContext,
    fileId: string,
    actor: HomeworkActor,
  ): Promise<HomeworkFileUrl>;
}

const FILE_URL_TTL_SECONDS = 300;

/**
 * Today's date in the school's own timezone. With UTC, work handed in before 05:30 IST
 * would count as the previous day and late submissions would look on time.
 */
export function schoolToday(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Keeps the student's own file name readable, without path parts, control or text-direction characters. */
export function cleanDisplayName(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? '';
  const cleaned = base.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim();
  return (cleaned || 'homework-file').slice(0, 150);
}

/**
 * Object keys of the homework files a cascading delete is about to orphan.
 * `where` may filter on homework_submissions, homework_assignments or classes.
 */
export async function collectHomeworkFileKeys(db: TenantDb, where: SQL): Promise<string[]> {
  const rows = await db
    .selectDistinct({ objectKey: homeworkSubmissionFiles.objectKey })
    .from(homeworkSubmissionFiles)
    .innerJoin(homeworkSubmissions, eq(homeworkSubmissionFiles.submissionId, homeworkSubmissions.id))
    .innerJoin(homeworkAssignments, eq(homeworkSubmissions.homeworkId, homeworkAssignments.id))
    .innerJoin(classes, eq(homeworkAssignments.classId, classes.id))
    .where(where);
  return rows.map((row) => row.objectKey);
}

/** School Admin, Academic Coordinator, or a Sub Admin holding the academics grant. */
function managesAllHomework(actor: HomeworkActor): boolean {
  return hasPermission(
    actor.effectiveRoles,
    'school:academics:manage',
    actor.departmentPermissions ?? [],
  );
}

export class PgHomeworkService implements HomeworkService {
  constructor(private readonly storageService: ObjectStorageService) {}

  // --- Student ---

  async getStudentFeed(tenant: TenantContext, studentUserId: string): Promise<StudentHomeworkFeed> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudent(db, studentUserId);
      if (!student.classId) return { pendingCount: 0, overdueCount: 0, items: [] };

      const today = schoolToday(tenant.timezone);
      const rows = await db
        .select({
          homework: homeworkAssignments,
          subjectName: subjects.name,
          submission: homeworkSubmissions,
        })
        .from(homeworkAssignments)
        .innerJoin(subjects, eq(homeworkAssignments.subjectId, subjects.id))
        .leftJoin(
          homeworkSubmissions,
          and(
            eq(homeworkSubmissions.homeworkId, homeworkAssignments.id),
            eq(homeworkSubmissions.studentId, student.id),
          ),
        )
        .where(eq(homeworkAssignments.classId, student.classId))
        .orderBy(desc(homeworkAssignments.dueDate), desc(homeworkAssignments.createdAt))
        .limit(50);

      const items = rows.map(({ homework, subjectName, submission }) => ({
        id: homework.id,
        subjectId: homework.subjectId,
        subjectName,
        title: homework.title,
        description: homework.description,
        attachmentUrl: homework.attachmentUrl,
        dueDate: homework.dueDate,
        maxMarks: homework.maxMarks,
        submissionStatus: (submission?.status ?? 'pending') as 'pending' | SubmissionStatus,
        isOverdue: !submission && homework.dueDate < today,
        isLate: submission?.isLate ?? false,
        submittedAt: submission?.submittedAt.toISOString() ?? null,
        marksObtained: submission?.marksObtained ?? null,
        teacherFeedback: submission?.teacherFeedback ?? null,
      }));

      return {
        pendingCount: items.filter((i) => ['pending', 'returned'].includes(i.submissionStatus))
          .length,
        overdueCount: items.filter((i) => i.isOverdue).length,
        items,
      };
    });
  }

  async getStudentSubmission(tenant: TenantContext, studentUserId: string, homeworkId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudent(db, studentUserId);
      const [submission] = await db
        .select()
        .from(homeworkSubmissions)
        .where(this.ownSubmission(homeworkId, student.id))
        .limit(1);
      return submission ? this.buildSubmissionView(db, submission) : null;
    });
  }

  async submit(
    tenant: TenantContext,
    studentUserId: string,
    homeworkId: string,
    input: SubmitHomeworkInput,
    uploads: readonly HomeworkUpload[],
  ) {
    const keepFileIds = [...new Set(input.keepFileIds)];
    const totalFiles = keepFileIds.length + uploads.length;
    if (totalFiles > MAX_HOMEWORK_FILES) {
      throw new BadRequestError(`You can attach up to ${MAX_HOMEWORK_FILES} files`);
    }
    if (!input.submissionText && !input.attachmentUrl && totalFiles === 0) {
      throw new BadRequestError('Write your answer or attach at least one file');
    }
    const files = uploads.map((upload) => ({
      fileName: cleanDisplayName(upload.fileName),
      contentType: inferAndValidateDocumentType(upload.fileName, upload.contentType, upload.bytes),
      bytes: upload.bytes,
    }));

    // Check access before anything is written to storage.
    const student = await withTenantDb(tenant.schemaName, async (db) => {
      const found = await this.requireStudent(db, studentUserId);
      const homework = await this.requireHomework(db, homeworkId);
      if (homework.classId !== found.classId) {
        throw new ForbiddenError('This homework assignment is not for your class');
      }
      const [current] = await db
        .select()
        .from(homeworkSubmissions)
        .where(this.ownSubmission(homeworkId, found.id))
        .limit(1);
      this.assertCanSubmit(current, input.baseAttemptNumber);
      return found;
    });

    const uploaded: UploadObjectResult[] = [];
    try {
      for (const file of files) {
        uploaded.push(
          await this.storageService.uploadObject({
            key: `tenants/${tenant.slug}/homework/${homeworkId}/${student.id}/${crypto.randomUUID()}`,
            body: file.bytes,
            contentType: file.contentType,
            metadata: { tenant: tenant.slug, homework_id: homeworkId, student_id: student.id },
          }),
        );
      }

      return await withTenantDb(tenant.schemaName, async (db) => {
        const homework = await this.requireHomework(db, homeworkId);
        const [current] = await db
          .select()
          .from(homeworkSubmissions)
          .where(this.ownSubmission(homeworkId, student.id))
          .for('update')
          .limit(1);
        this.assertCanSubmit(current, input.baseAttemptNumber);
        const keptFiles = await this.findKeptFiles(db, current, keepFileIds);

        // A correction the teacher asked for is not late just because the due date has passed.
        const isLate =
          current?.status === 'returned'
            ? current.isLate
            : schoolToday(tenant.timezone) > homework.dueDate;
        const saved = await this.saveAttempt(db, homeworkId, student.id, current, {
          status: isLate ? 'late' : 'submitted',
          isLate,
          submissionText: input.submissionText || null,
          attachmentUrl: input.attachmentUrl ?? null,
        });

        const fileRows = [
          ...keptFiles.map(({ fileName, contentType, sizeBytes, bucketName, objectKey }) => ({
            fileName,
            contentType,
            sizeBytes,
            bucketName,
            objectKey,
          })),
          ...uploaded.map((object, index) => ({
            fileName: files[index]!.fileName,
            contentType: files[index]!.contentType,
            sizeBytes: object.sizeBytes,
            bucketName: object.bucket,
            objectKey: object.key,
          })),
        ];
        if (fileRows.length > 0) {
          await db.insert(homeworkSubmissionFiles).values(
            fileRows.map((row, position) => ({
              ...row,
              position,
              submissionId: saved.id,
              attemptNumber: saved.attemptNumber,
            })),
          );
        }
        return this.buildSubmissionView(db, saved);
      });
    } catch (err) {
      await this.storageService.deleteObjects(uploaded.map((object) => object.key));
      throw err;
    }
  }

  async getStudentFileUrl(tenant: TenantContext, studentUserId: string, fileId: string) {
    const file = await withTenantDb(tenant.schemaName, async (db) => {
      const student = await this.requireStudent(db, studentUserId);
      const found = await this.requireFile(db, fileId);
      if (found.studentId !== student.id) throw new NotFoundError('File not found');
      return found.file;
    });
    return this.presign(file);
  }

  // --- Teacher / Admin ---

  async listTargets(tenant: TenantContext, actor: HomeworkActor) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select({
          classId: classes.id,
          gradeName: classes.gradeName,
          section: classes.section,
          subjectId: subjects.id,
          subjectName: subjects.name,
        })
        .from(subjectTeacherAssignments)
        .innerJoin(classes, eq(subjectTeacherAssignments.classId, classes.id))
        .innerJoin(subjects, eq(subjectTeacherAssignments.subjectId, subjects.id))
        .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
        .where(
          managesAllHomework(actor)
            ? undefined
            : and(eq(staffProfiles.authUserId, actor.userId), eq(staffProfiles.isActive, true)),
        )
        .orderBy(
          asc(classes.displayOrder),
          asc(classes.gradeName),
          asc(classes.section),
          asc(subjects.name),
        ),
    );
  }

  async listHomework(tenant: TenantContext, query: ListHomeworkQuery, actor: HomeworkActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const where = and(
        query.classId ? eq(homeworkAssignments.classId, query.classId) : undefined,
        query.subjectId ? eq(homeworkAssignments.subjectId, query.subjectId) : undefined,
        managesAllHomework(actor)
          ? undefined
          : exists(
              db
                .select({ id: subjectTeacherAssignments.id })
                .from(subjectTeacherAssignments)
                .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
                .where(
                  and(
                    eq(subjectTeacherAssignments.classId, homeworkAssignments.classId),
                    eq(subjectTeacherAssignments.subjectId, homeworkAssignments.subjectId),
                    eq(staffProfiles.authUserId, actor.userId),
                    eq(staffProfiles.isActive, true),
                  ),
                ),
            ),
      );

      const pageQuery = db
        .select({
          homework: homeworkAssignments,
          gradeName: classes.gradeName,
          section: classes.section,
          subjectName: subjects.name,
        })
        .from(homeworkAssignments)
        .innerJoin(classes, eq(homeworkAssignments.classId, classes.id))
        .innerJoin(subjects, eq(homeworkAssignments.subjectId, subjects.id))
        .where(where)
        .orderBy(
          desc(homeworkAssignments.dueDate),
          desc(homeworkAssignments.createdAt),
          asc(homeworkAssignments.id),
        )
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      const [[totalRow], rows] = await Promise.all([
        db.select({ total: count() }).from(homeworkAssignments).where(where),
        pageQuery,
      ]);

      const homeworkIds = rows.map((row) => row.homework.id);
      const classIds = [...new Set(rows.map((row) => row.homework.classId))];
      const [statusCounts, classSizes] =
        homeworkIds.length > 0
          ? await Promise.all([
              db
                .select({
                  homeworkId: homeworkSubmissions.homeworkId,
                  status: homeworkSubmissions.status,
                  total: count(),
                })
                .from(homeworkSubmissions)
                .where(inArray(homeworkSubmissions.homeworkId, homeworkIds))
                .groupBy(homeworkSubmissions.homeworkId, homeworkSubmissions.status),
              db
                .select({ classId: students.classId, total: count() })
                .from(students)
                .where(and(inArray(students.classId, classIds), eq(students.status, 'active')))
                .groupBy(students.classId),
            ])
          : [[], []];

      const items = rows.map(({ homework, ...labels }) => {
        const countOf = (...statuses: SubmissionStatus[]) =>
          statusCounts
            .filter(
              (row) =>
                row.homeworkId === homework.id && (statuses as string[]).includes(row.status),
            )
            .reduce((sum, row) => sum + row.total, 0);
        return {
          ...this.toSummary(homework, labels),
          classSize: classSizes.find((row) => row.classId === homework.classId)?.total ?? 0,
          submittedCount: countOf('submitted', 'late', 'reviewed', 'returned'),
          toReviewCount: countOf('submitted', 'late'),
          reviewedCount: countOf('reviewed'),
          returnedCount: countOf('returned'),
        };
      });

      return { items, total: totalRow?.total ?? 0, page: query.page, pageSize: query.pageSize };
    });
  }

  async getHomework(tenant: TenantContext, homeworkId: string, actor: HomeworkActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const { homework, canReview } = await this.requireHomeworkAccess(db, homeworkId, actor);
      const labelsQuery = db
        .select({
          gradeName: classes.gradeName,
          section: classes.section,
          subjectName: subjects.name,
        })
        .from(classes)
        .innerJoin(subjects, eq(subjects.id, homework.subjectId))
        .where(eq(classes.id, homework.classId))
        .limit(1);

      // The current class list, plus anyone who submitted and has since moved or left.
      const rowsQuery = db
        .select({ student: students, submission: homeworkSubmissions })
        .from(students)
        .leftJoin(homeworkSubmissions, this.ownSubmission(homework.id, students.id))
        .where(
          or(
            and(eq(students.classId, homework.classId), eq(students.status, 'active')),
            isNotNull(homeworkSubmissions.id),
          ),
        )
        .orderBy(asc(students.fullName));
      const [[labels], rows] = await Promise.all([labelsQuery, rowsQuery]);

      return {
        homework: this.toSummary(homework, labels!),
        isPastDue: schoolToday(tenant.timezone) > homework.dueDate,
        canReview,
        students: rows.map(({ student, submission }) => ({
          studentId: student.id,
          fullName: student.fullName,
          rollNumber: student.rollNumber,
          submissionId: submission?.id ?? null,
          status: (submission?.status ?? 'missing') as 'missing' | SubmissionStatus,
          isLate: submission?.isLate ?? false,
          attemptNumber: submission?.attemptNumber ?? null,
          submittedAt: submission?.submittedAt.toISOString() ?? null,
          marksObtained: submission?.marksObtained ?? null,
        })),
      };
    });
  }

  async getSubmission(
    tenant: TenantContext,
    homeworkId: string,
    submissionId: string,
    actor: HomeworkActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      await this.requireHomeworkAccess(db, homeworkId, actor);
      const [submission] = await db
        .select()
        .from(homeworkSubmissions)
        .where(
          and(
            eq(homeworkSubmissions.id, submissionId),
            eq(homeworkSubmissions.homeworkId, homeworkId),
          ),
        )
        .limit(1);
      if (!submission) throw new NotFoundError('Submission not found');
      return this.buildSubmissionView(db, submission);
    });
  }

  async createHomework(tenant: TenantContext, input: CreateHomeworkInput, actor: HomeworkActor) {
    if (input.dueDate < schoolToday(tenant.timezone)) {
      throw new BadRequestError('Due date cannot be in the past');
    }
    return withTenantDb(tenant.schemaName, async (db) => {
      const [target] = await db
        .select({ classId: classes.id })
        .from(classes)
        .innerJoin(subjects, eq(subjects.id, input.subjectId))
        .where(eq(classes.id, input.classId))
        .limit(1);
      if (!target) throw new BadRequestError('Choose an existing class and subject');
      if (
        !managesAllHomework(actor) &&
        !(await this.isAssignedTeacher(db, input.classId, input.subjectId, actor.userId))
      ) {
        throw new ForbiddenError('You can only give homework for a class and subject you teach');
      }

      const [created] = await db
        .insert(homeworkAssignments)
        .values({
          classId: input.classId,
          subjectId: input.subjectId,
          assignedByUserId: actor.userId,
          title: input.title,
          description: input.description,
          attachmentUrl: input.attachmentUrl ?? null,
          dueDate: input.dueDate,
          maxMarks: input.maxMarks ?? null,
        })
        .returning();
      return created!;
    });
  }

  async deleteHomework(tenant: TenantContext, homeworkId: string, actor: HomeworkActor) {
    const objectKeys = await withTenantDb(tenant.schemaName, async (db) => {
      const homework = await this.requireHomework(db, homeworkId);
      if (!managesAllHomework(actor) && homework.assignedByUserId !== actor.userId) {
        throw new ForbiddenError('You can only delete homework assignments that you created');
      }
      const keys = await collectHomeworkFileKeys(db, eq(homeworkAssignments.id, homeworkId));
      await db.delete(homeworkAssignments).where(eq(homeworkAssignments.id, homeworkId));
      await this.audit(db, actor, 'homework.deleted', 'homework', homeworkId, {
        title: homework.title,
        classId: homework.classId,
        fileCount: keys.length,
      });
      return keys;
    });
    await this.storageService.deleteObjects(objectKeys);
    return { deleted: true as const, id: homeworkId };
  }

  async reviewSubmission(
    tenant: TenantContext,
    homeworkId: string,
    submissionId: string,
    input: ReviewSubmissionInput,
    actor: HomeworkActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const { homework, canReview } = await this.requireHomeworkAccess(db, homeworkId, actor);
      if (!canReview) {
        throw new ForbiddenError(
          'Only the assigned subject teacher or the School Admin can review this homework',
        );
      }
      const [submission] = await db
        .select()
        .from(homeworkSubmissions)
        .where(
          and(
            eq(homeworkSubmissions.id, submissionId),
            eq(homeworkSubmissions.homeworkId, homeworkId),
          ),
        )
        .for('update')
        .limit(1);
      if (!submission) throw new NotFoundError('Submission not found');
      if (submission.attemptNumber !== input.attemptNumber) {
        throw new ConflictError(
          'The student sent a newer version while you were reviewing. Open it again to see the latest work.',
        );
      }

      const marksObtained = this.resolveMarks(homework, input);
      const [saved] = await db
        .update(homeworkSubmissions)
        .set({
          status: input.decision,
          marksObtained,
          teacherFeedback: input.feedback || null,
          reviewedAt: new Date(),
          reviewedByUserId: actor.userId,
        })
        .where(eq(homeworkSubmissions.id, submissionId))
        .returning();
      await this.audit(
        db,
        actor,
        `homework_submission.${input.decision}`,
        'homework_submission',
        submissionId,
        { homeworkId, attemptNumber: submission.attemptNumber, marksObtained },
      );
      return this.buildSubmissionView(db, saved!);
    });
  }

  async getTeacherFileUrl(tenant: TenantContext, fileId: string, actor: HomeworkActor) {
    const file = await withTenantDb(tenant.schemaName, async (db) => {
      const found = await this.requireFile(db, fileId);
      await this.requireHomeworkAccess(db, found.homeworkId, actor);
      return found.file;
    });
    return this.presign(file);
  }

  // --- Helpers ---

  private ownSubmission(homeworkId: string, studentId: string | typeof students.id) {
    return and(
      eq(homeworkSubmissions.homeworkId, homeworkId),
      eq(homeworkSubmissions.studentId, studentId),
    );
  }

  private async requireStudent(db: TenantDb, authUserId: string) {
    const [student] = await db
      .select()
      .from(students)
      .where(eq(students.authUserId, authUserId))
      .limit(1);
    if (!student) throw new NotFoundError('Student profile not linked to this user account');
    return student;
  }

  private async requireHomework(db: TenantDb, homeworkId: string) {
    const [homework] = await db
      .select()
      .from(homeworkAssignments)
      .where(eq(homeworkAssignments.id, homeworkId))
      .limit(1);
    if (!homework) throw new NotFoundError('Homework assignment not found');
    return homework;
  }

  private async isAssignedTeacher(
    db: TenantDb,
    classId: string | SQL,
    subjectId: string | SQL,
    authUserId: string,
  ): Promise<boolean> {
    const [row] = await db
      .select({ id: subjectTeacherAssignments.id })
      .from(subjectTeacherAssignments)
      .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
      .where(
        and(
          eq(subjectTeacherAssignments.classId, classId),
          eq(subjectTeacherAssignments.subjectId, subjectId),
          eq(staffProfiles.authUserId, authUserId),
          eq(staffProfiles.isActive, true),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** Who may open student work, and who may also mark it. */
  private async requireHomeworkAccess(db: TenantDb, homeworkId: string, actor: HomeworkActor) {
    const ofHomework = (column: typeof homeworkAssignments.classId | typeof homeworkAssignments.subjectId) =>
      sql`(${db.select({ id: column }).from(homeworkAssignments).where(eq(homeworkAssignments.id, homeworkId))})`;
    const [homework, isAssigned] = await Promise.all([
      this.requireHomework(db, homeworkId),
      this.isAssignedTeacher(
        db,
        ofHomework(homeworkAssignments.classId),
        ofHomework(homeworkAssignments.subjectId),
        actor.userId,
      ),
    ]);
    if (!isAssigned && !managesAllHomework(actor)) {
      throw new ForbiddenError('You can only open homework for a class and subject you teach');
    }
    return { homework, canReview: isAssigned || actor.effectiveRoles.includes('SCHOOL_ADMIN') };
  }

  private assertCanSubmit(
    current: SubmissionRow | undefined,
    baseAttemptNumber: number | undefined,
  ): void {
    if (current?.status === 'reviewed') {
      throw new ConflictError('Your teacher has already reviewed this homework');
    }
    if (baseAttemptNumber !== undefined && baseAttemptNumber !== (current?.attemptNumber ?? 0)) {
      throw new ConflictError(
        'This homework changed since you opened it. Open it again to see the latest version.',
      );
    }
  }

  private async findKeptFiles(
    db: TenantDb,
    current: SubmissionRow | undefined,
    keepFileIds: string[],
  ): Promise<FileRow[]> {
    if (keepFileIds.length === 0) return [];
    const kept = current
      ? await db
          .select()
          .from(homeworkSubmissionFiles)
          .where(
            and(
              eq(homeworkSubmissionFiles.submissionId, current.id),
              eq(homeworkSubmissionFiles.attemptNumber, current.attemptNumber),
              inArray(homeworkSubmissionFiles.id, keepFileIds),
            ),
          )
          .orderBy(asc(homeworkSubmissionFiles.position))
      : [];
    if (kept.length !== keepFileIds.length) {
      throw new BadRequestError('One of the files you kept is no longer available');
    }
    return kept;
  }

  /** Saves the first attempt, or archives the current one and replaces it. */
  private async saveAttempt(
    db: TenantDb,
    homeworkId: string,
    studentId: string,
    current: SubmissionRow | undefined,
    answer: Pick<SubmissionRow, 'status' | 'isLate' | 'submissionText' | 'attachmentUrl'>,
  ): Promise<SubmissionRow> {
    if (!current) {
      const [created] = await db
        .insert(homeworkSubmissions)
        .values({ ...answer, homeworkId, studentId })
        .onConflictDoNothing()
        .returning();
      if (!created) {
        throw new ConflictError('This homework was just submitted from another device');
      }
      return created;
    }

    await db.insert(homeworkSubmissionVersions).values({
      submissionId: current.id,
      attemptNumber: current.attemptNumber,
      status: current.status,
      isLate: current.isLate,
      submissionText: current.submissionText,
      attachmentUrl: current.attachmentUrl,
      submittedAt: current.submittedAt,
      teacherFeedback: current.teacherFeedback,
      reviewedAt: current.reviewedAt,
      reviewedByUserId: current.reviewedByUserId,
    });
    const [updated] = await db
      .update(homeworkSubmissions)
      .set({
        ...answer,
        attemptNumber: current.attemptNumber + 1,
        submittedAt: new Date(),
        marksObtained: null,
        teacherFeedback: null,
        reviewedAt: null,
        reviewedByUserId: null,
      })
      .where(eq(homeworkSubmissions.id, current.id))
      .returning();
    return updated!;
  }

  private resolveMarks(homework: HomeworkRow, input: ReviewSubmissionInput): number | null {
    if (input.decision === 'returned') return null;
    const marks = input.marksObtained ?? null;
    if (homework.maxMarks === null) {
      if (marks !== null) {
        throw new BadRequestError('This homework is feedback only and does not take marks');
      }
      return null;
    }
    if (marks === null) throw new BadRequestError('Enter marks for this homework');
    if (marks > homework.maxMarks) {
      throw new BadRequestError(`Marks cannot be more than ${homework.maxMarks}`);
    }
    return marks;
  }

  private async audit(
    db: TenantDb,
    actor: HomeworkActor,
    action: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await db.insert(tenantAuditLogs).values({
      actorId: actor.userId,
      actorRole: actor.effectiveRoles[0] ?? 'STAFF',
      action,
      entityType,
      entityId,
      metadata,
    });
  }

  private toSummary(
    homework: HomeworkRow,
    labels: { gradeName: string; section: string; subjectName: string },
  ): HomeworkSummary {
    return {
      id: homework.id,
      classId: homework.classId,
      subjectId: homework.subjectId,
      gradeName: labels.gradeName,
      section: labels.section,
      subjectName: labels.subjectName,
      title: homework.title,
      description: homework.description,
      attachmentUrl: homework.attachmentUrl,
      dueDate: homework.dueDate,
      maxMarks: homework.maxMarks,
      createdAt: homework.createdAt.toISOString(),
    };
  }

  private async requireFile(db: TenantDb, fileId: string) {
    const [row] = await db
      .select({
        file: homeworkSubmissionFiles,
        studentId: homeworkSubmissions.studentId,
        homeworkId: homeworkSubmissions.homeworkId,
      })
      .from(homeworkSubmissionFiles)
      .innerJoin(
        homeworkSubmissions,
        eq(homeworkSubmissionFiles.submissionId, homeworkSubmissions.id),
      )
      .where(eq(homeworkSubmissionFiles.id, fileId))
      .limit(1);
    if (!row) throw new NotFoundError('File not found');
    return row;
  }

  private async presign(file: FileRow): Promise<HomeworkFileUrl> {
    const url = await this.storageService.getPresignedUrl({
      key: file.objectKey,
      expiresInSeconds: FILE_URL_TTL_SECONDS,
      fileName: file.fileName,
      contentType: file.contentType,
      disposition: 'inline',
    });
    return {
      id: file.id,
      fileName: file.fileName,
      contentType: file.contentType,
      url,
      expiresInSeconds: FILE_URL_TTL_SECONDS,
    };
  }

  private async buildSubmissionView(
    db: TenantDb,
    submission: SubmissionRow,
  ): Promise<HomeworkSubmissionView> {
    const versions = await db
      .select()
      .from(homeworkSubmissionVersions)
      .where(eq(homeworkSubmissionVersions.submissionId, submission.id))
      .orderBy(desc(homeworkSubmissionVersions.attemptNumber));
    const fileRows = await db
      .select()
      .from(homeworkSubmissionFiles)
      .where(eq(homeworkSubmissionFiles.submissionId, submission.id))
      .orderBy(asc(homeworkSubmissionFiles.position));

    const toAttempt = (row: SubmissionRow | (typeof versions)[number]): HomeworkAttemptView => ({
      attemptNumber: row.attemptNumber,
      status: row.status as SubmissionStatus,
      isLate: row.isLate,
      submissionText: row.submissionText,
      attachmentUrl: row.attachmentUrl,
      submittedAt: row.submittedAt.toISOString(),
      teacherFeedback: row.teacherFeedback,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      files: fileRows
        .filter((file) => file.attemptNumber === row.attemptNumber)
        .map(({ id, fileName, contentType, sizeBytes }) => ({
          id,
          fileName,
          contentType,
          sizeBytes,
        })),
    });

    return {
      id: submission.id,
      homeworkId: submission.homeworkId,
      ...toAttempt(submission),
      marksObtained: submission.marksObtained,
      previousAttempts: versions.map(toAttempt),
    };
  }
}
