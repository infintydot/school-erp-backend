import crypto from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { hasPermission, type DepartmentKey, type Role } from '../../auth/roles.js';
import { getSaasDb, type SaasDb } from '../../db/client.js';
import { authAccounts, authUsers } from '../../db/schemas/saas.schema.js';
import {
  academicYears,
  announcements,
  attendanceRecords,
  classes,
  homeworkAssignments,
  homeworkSubmissions,
  staffDocuments,
  staffProfiles,
  studentFeeLedgers,
  students,
  subjects,
  subjectTeacherAssignments,
  timetableSlots,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';
import type { ObjectStorageService } from '../../lib/storage.js';
import { collectHomeworkFileKeys } from '../homework/homework.service.js';
import { inOwnClasses, seesOnlyOwnStudents } from '../teachers/class-workspace.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import {
  assertNoNewClashes,
  deferClashRules,
  DRAFT,
  LIVE,
  rethrowClash,
} from '../timetable/timetable.clashes.js';
import { lockTimetable } from '../timetable/timetable.draft.js';
import {
  assertMayGiveRoles,
  loadStaffRoles,
  setExtraRoles,
  staffOfClasses,
  syncTeacherRoles,
  type CoordinatorRole,
  type RoleGiver,
  type StaffRoles,
} from './staff-roles.js';
import type {
  AssignSubjectTeacherInput,
  CreateAcademicYearInput,
  CreateAnnouncementInput,
  CreateClassInput,
  CreateStaffInput,
  CreateStudentInput,
  CreateSubjectInput,
  ListStudentsQuery,
  UpdateStaffPermissionsInput,
  UpdateStudentInput,
} from './school-master.schemas.js';
import { schoolToday } from '../homework/homework.service.js';
import { loadClassRegisters, type ClassRegisters } from '../teachers/class-registers.js';

export interface SchoolDashboardSummary {
  students: { total: number; active: number };
  staff: { total: number; active: number };
  classes: { total: number };
  subjects: { total: number };
  attendanceToday?: {
    present: number;
    absent: number;
    late: number;
    excused: number;
    markedPercentage: number;
  };
  financeSummary?: {
    totalBilledMinorUnits: number;
    totalCollectedMinorUnits: number;
    pendingDuesMinorUnits: number;
  };
  recentAnnouncements: Array<{
    id: string;
    title: string;
    category: string;
    targetAudience: string;
    publishedAt: string;
  }>;
}

export interface ProvisionedCredential {
  email: string;
  role: Role;
  temporaryPassword: string;
}

export interface SchoolMasterActor {
  userId: string;
  role: Role;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

export interface SchoolMasterService {
  getDashboard(tenant: TenantContext): Promise<SchoolDashboardSummary>;
  /** Attendance today for every class, with who takes it. */
  getTodayRegisters(tenant: TenantContext): Promise<ClassRegisters>;

  // Academic Years
  listAcademicYears(tenant: TenantContext): Promise<Array<typeof academicYears.$inferSelect>>;
  createAcademicYear(
    tenant: TenantContext,
    input: CreateAcademicYearInput,
  ): Promise<typeof academicYears.$inferSelect>;
  deleteAcademicYear(tenant: TenantContext, yearId: string): Promise<{ deleted: true; id: string }>;

  // Classes & Sections
  listClasses(
    tenant: TenantContext,
    academicYearId?: string,
  ): Promise<Array<(typeof classes.$inferSelect) & { classTeacherName?: string | null }>>;
  createClass(tenant: TenantContext, input: CreateClassInput): Promise<typeof classes.$inferSelect>;
  deleteClass(tenant: TenantContext, classId: string): Promise<{ deleted: true; id: string }>;
  assignClassTeacher(
    tenant: TenantContext,
    classId: string,
    staffId: string | null,
  ): Promise<typeof classes.$inferSelect>;

  // Subjects & Subject-Teacher Assignments
  listSubjects(tenant: TenantContext): Promise<Array<typeof subjects.$inferSelect>>;
  createSubject(
    tenant: TenantContext,
    input: CreateSubjectInput,
  ): Promise<typeof subjects.$inferSelect>;
  deleteSubject(tenant: TenantContext, subjectId: string): Promise<{ deleted: true; id: string }>;
  listSubjectAssignments(
    tenant: TenantContext,
    filters: { classId?: string; staffId?: string },
  ): Promise<Array<typeof subjectTeacherAssignments.$inferSelect>>;
  assignSubjectTeacher(
    tenant: TenantContext,
    input: AssignSubjectTeacherInput,
  ): Promise<typeof subjectTeacherAssignments.$inferSelect>;
  deleteSubjectAssignment(
    tenant: TenantContext,
    assignmentId: string,
  ): Promise<{ deleted: true; id: string }>;

  // Timetable
  getClassTimetable(
    tenant: TenantContext,
    classId: string,
  ): Promise<Array<typeof timetableSlots.$inferSelect>>;

  // Staff
  listStaff(tenant: TenantContext): Promise<
    Array<
      (typeof staffProfiles.$inferSelect) & {
        documents?: Array<typeof staffDocuments.$inferSelect>;
        documentsCount?: number;
        secondaryRoles?: string[];
      }
    >
  >;
  createStaff(
    tenant: TenantContext,
    input: CreateStaffInput,
    actor: RoleGiver,
  ): Promise<{
    staff: typeof staffProfiles.$inferSelect;
    credential?: ProvisionedCredential;
  }>;
  updateStaffPermissions(
    tenant: TenantContext,
    staffId: string,
    input: UpdateStaffPermissionsInput,
  ): Promise<typeof staffProfiles.$inferSelect>;
  getStaffRoles(tenant: TenantContext, staffId: string, viewerUserId: string): Promise<StaffRoles>;
  setExtraRoles(
    tenant: TenantContext,
    staffId: string,
    roles: CoordinatorRole[],
    actor: SchoolMasterActor,
  ): Promise<void>;
  deleteStaff(
    tenant: TenantContext,
    staffId: string,
    actor?: SchoolMasterActor,
  ): Promise<{ deleted: true; id: string }>;

  // Students
  listStudents(
    tenant: TenantContext,
    query: ListStudentsQuery,
    viewer?: TeachersActor,
  ): Promise<{
    items: Array<typeof students.$inferSelect>;
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>;
  getStudentById(
    tenant: TenantContext,
    studentId: string,
    viewer?: TeachersActor,
  ): Promise<typeof students.$inferSelect>;
  createStudent(
    tenant: TenantContext,
    input: CreateStudentInput,
  ): Promise<{
    student: typeof students.$inferSelect;
    credentials: ProvisionedCredential[];
  }>;
  updateStudent(
    tenant: TenantContext,
    studentId: string,
    input: UpdateStudentInput,
  ): Promise<typeof students.$inferSelect>;
  deleteStudent(tenant: TenantContext, studentId: string): Promise<{ deleted: true; id: string }>;

  // Announcements
  listAnnouncements(
    tenant: TenantContext,
    viewerRole: Role,
    actor?: SchoolMasterActor,
  ): Promise<
    Array<{
      id: string;
      title: string;
      body: string;
      category: string;
      targetAudience: string;
      targetClassId: string | null;
      publishedAt: string;
      expiresAt: string | null;
    }>
  >;
  createAnnouncement(
    tenant: TenantContext,
    input: CreateAnnouncementInput,
    publishedByUserId: string,
  ): Promise<{
    id: string;
    title: string;
    body: string;
    category: string;
    targetAudience: string;
    targetClassId: string | null;
    publishedAt: string;
    expiresAt: string | null;
  }>;
  deleteAnnouncement(
    tenant: TenantContext,
    announcementId: string,
  ): Promise<{ deleted: true; id: string }>;
}

function generateTempPassword(): string {
  return `Usr@${crypto.randomBytes(8).toString('base64url')}7`;
}

function mapPgUniqueError(err: unknown, conflictMessage: string): never {
  const code = pgErrorCode(err);
  if (code === '23505') {
    throw new ConflictError(conflictMessage);
  }
  if (code === '23503') {
    throw new BadRequestError('Referenced academic year, class, subject, or staff does not exist');
  }
  rethrowClash(err);
}

export class PgSchoolMasterService implements SchoolMasterService {
  constructor(
    private readonly saasDbProvider: () => SaasDb = getSaasDb,
    private readonly storageService?: ObjectStorageService,
  ) {}

  async getTodayRegisters(tenant: TenantContext): Promise<ClassRegisters> {
    return withTenantDb(tenant.schemaName, (db) => loadClassRegisters(db, schoolToday(tenant.timezone)));
  }

  async getDashboard(tenant: TenantContext): Promise<SchoolDashboardSummary> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const today = new Date().toISOString().slice(0, 10);
      const [
        totalStudentsRes,
        activeStudentsRes,
        totalStaffRes,
        activeStaffRes,
        classesRes,
        subjectsRes,
        recentNotices,
        todayAttRows,
        feeTotalsRes,
      ] = await Promise.all([
        db.select({ total: count() }).from(students),
        db.select({ total: count() }).from(students).where(eq(students.status, 'active')),
        db.select({ total: count() }).from(staffProfiles),
        db.select({ total: count() }).from(staffProfiles).where(eq(staffProfiles.isActive, true)),
        db.select({ total: count() }).from(classes),
        db.select({ total: count() }).from(subjects).where(eq(subjects.isActive, true)),
        db
          .select({
            id: announcements.id,
            title: announcements.title,
            category: announcements.category,
            targetAudience: announcements.targetAudience,
            publishedAt: announcements.publishedAt,
          })
          .from(announcements)
          .orderBy(desc(announcements.publishedAt))
          .limit(5),
        db
          .select({
            status: attendanceRecords.status,
            total: count(),
          })
          .from(attendanceRecords)
          .where(eq(attendanceRecords.attendanceDate, today))
          .groupBy(attendanceRecords.status),
        db
          .select({
            totalBilled: sql<string>`COALESCE(SUM(${studentFeeLedgers.amountDueMinorUnits}), 0)`,
            totalCollected: sql<string>`COALESCE(SUM(${studentFeeLedgers.amountPaidMinorUnits}), 0)`,
          })
          .from(studentFeeLedgers),
      ]);

      const activeStudentsCount = Number(activeStudentsRes[0]?.total ?? 0);
      const attByStatus: Record<string, number> = {};
      let totalMarkedToday = 0;
      for (const row of todayAttRows) {
        const n = Number(row.total);
        attByStatus[row.status] = n;
        totalMarkedToday += n;
      }

      const present = attByStatus['present'] ?? 0;
      const absent = attByStatus['absent'] ?? 0;
      const late = attByStatus['late'] ?? 0;
      const excused = attByStatus['excused'] ?? 0;
      const markedPercentage =
        activeStudentsCount > 0
          ? Math.min(100, Math.round((totalMarkedToday / activeStudentsCount) * 10000) / 100)
          : 0;

      const totalBilledMinorUnits = Number(feeTotalsRes[0]?.totalBilled ?? 0);
      const totalCollectedMinorUnits = Number(feeTotalsRes[0]?.totalCollected ?? 0);

      return {
        students: {
          total: Number(totalStudentsRes[0]?.total ?? 0),
          active: activeStudentsCount,
        },
        staff: {
          total: Number(totalStaffRes[0]?.total ?? 0),
          active: Number(activeStaffRes[0]?.total ?? 0),
        },
        classes: { total: Number(classesRes[0]?.total ?? 0) },
        subjects: { total: Number(subjectsRes[0]?.total ?? 0) },
        attendanceToday: {
          present,
          absent,
          late,
          excused,
          markedPercentage,
        },
        financeSummary: {
          totalBilledMinorUnits,
          totalCollectedMinorUnits,
          pendingDuesMinorUnits: Math.max(0, totalBilledMinorUnits - totalCollectedMinorUnits),
        },
        recentAnnouncements: recentNotices.map((n) => ({
          ...n,
          publishedAt: n.publishedAt.toISOString(),
        })),
      };
    });
  }

  async listAcademicYears(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(academicYears).orderBy(desc(academicYears.startDate)),
    );
  }

  async createAcademicYear(tenant: TenantContext, input: CreateAcademicYearInput) {
    if (input.endDate <= input.startDate) {
      throw new BadRequestError('endDate must be after startDate');
    }

    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        if (input.isCurrent) {
          await db.update(academicYears).set({ isCurrent: false, updatedAt: new Date() });
        }
        const [created] = await db
          .insert(academicYears)
          .values({
            name: input.name,
            startDate: input.startDate,
            endDate: input.endDate,
            isCurrent: input.isCurrent,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, `Academic year '${input.name}' already exists`);
    }
  }

  async deleteAcademicYear(tenant: TenantContext, yearId: string) {
    const objectKeys = await withTenantDb(tenant.schemaName, async (db) => {
      const keys = await collectHomeworkFileKeys(db, eq(classes.academicYearId, yearId));
      const teachers = await staffOfClasses(db, eq(classes.academicYearId, yearId));
      const [deleted] = await db
        .delete(academicYears)
        .where(eq(academicYears.id, yearId))
        .returning({ id: academicYears.id });
      if (!deleted) throw new NotFoundError('Academic year not found');
      await syncTeacherRoles(db, tenant.id, teachers);
      return keys;
    });
    await this.storageService?.deleteObjects(objectKeys);
    return { deleted: true as const, id: yearId };
  }

  async listClasses(tenant: TenantContext, academicYearId?: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select({
          id: classes.id,
          academicYearId: classes.academicYearId,
          gradeName: classes.gradeName,
          section: classes.section,
          displayOrder: classes.displayOrder,
          capacity: classes.capacity,
          classTeacherStaffId: classes.classTeacherStaffId,
          bellScheduleId: classes.bellScheduleId,
          classTeacherName: staffProfiles.fullName,
          createdAt: classes.createdAt,
          updatedAt: classes.updatedAt,
        })
        .from(classes)
        .leftJoin(staffProfiles, eq(classes.classTeacherStaffId, staffProfiles.id))
        .where(academicYearId ? eq(classes.academicYearId, academicYearId) : undefined)
        .orderBy(asc(classes.displayOrder), asc(classes.gradeName), asc(classes.section)),
    );
  }

  async createClass(tenant: TenantContext, input: CreateClassInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(classes)
          .values({
            academicYearId: input.academicYearId,
            gradeName: input.gradeName,
            section: input.section,
            displayOrder: input.displayOrder,
            capacity: input.capacity,
            classTeacherStaffId: input.classTeacherStaffId ?? null,
          })
          .returning();
        await syncTeacherRoles(db, tenant.id, [input.classTeacherStaffId]);
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, `Class ${input.gradeName}-${input.section} already exists for this academic year`);
    }
  }

  async deleteClass(tenant: TenantContext, classId: string) {
    const objectKeys = await withTenantDb(tenant.schemaName, async (db) => {
      const keys = await collectHomeworkFileKeys(db, eq(classes.id, classId));
      const teachers = await staffOfClasses(db, eq(classes.id, classId));
      const [deleted] = await db
        .delete(classes)
        .where(eq(classes.id, classId))
        .returning({ id: classes.id });
      if (!deleted) throw new NotFoundError('Class not found');
      await syncTeacherRoles(db, tenant.id, teachers);
      return keys;
    });
    await this.storageService?.deleteObjects(objectKeys);
    return { deleted: true as const, id: classId };
  }

  async assignClassTeacher(tenant: TenantContext, classId: string, staffId: string | null) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [previous] = await db
          .select({ staffId: classes.classTeacherStaffId })
          .from(classes)
          .where(eq(classes.id, classId))
          .for('update');
        const [updated] = await db
          .update(classes)
          .set({ classTeacherStaffId: staffId, updatedAt: new Date() })
          .where(eq(classes.id, classId))
          .returning();
        if (!updated) {
          throw new NotFoundError('Class not found');
        }
        await syncTeacherRoles(db, tenant.id, [previous?.staffId, staffId]);
        return updated;
      });
    } catch (err) {
      mapPgUniqueError(err, 'Unable to assign class teacher');
    }
  }

  async listSubjects(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(subjects).orderBy(asc(subjects.name)),
    );
  }

  async createSubject(tenant: TenantContext, input: CreateSubjectInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(subjects)
          .values({
            code: input.code,
            name: input.name,
            department: input.department ?? null,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, `Subject code '${input.code}' already exists`);
    }
  }

  async deleteSubject(tenant: TenantContext, subjectId: string) {
    const objectKeys = await withTenantDb(tenant.schemaName, async (db) => {
      const keys = await collectHomeworkFileKeys(db, eq(homeworkAssignments.subjectId, subjectId));
      const teachers = await db
        .select({ staffId: subjectTeacherAssignments.staffId })
        .from(subjectTeacherAssignments)
        .where(eq(subjectTeacherAssignments.subjectId, subjectId));
      const [deleted] = await db
        .delete(subjects)
        .where(eq(subjects.id, subjectId))
        .returning({ id: subjects.id });
      if (!deleted) throw new NotFoundError('Subject not found');
      await syncTeacherRoles(db, tenant.id, teachers.map((t) => t.staffId));
      return keys;
    });
    await this.storageService?.deleteObjects(objectKeys);
    return { deleted: true as const, id: subjectId };
  }

  async listSubjectAssignments(
    tenant: TenantContext,
    filters: { classId?: string; staffId?: string },
  ) {
    return withTenantDb(tenant.schemaName, (db) => {
      const conditions = [];
      if (filters.classId) conditions.push(eq(subjectTeacherAssignments.classId, filters.classId));
      if (filters.staffId) conditions.push(eq(subjectTeacherAssignments.staffId, filters.staffId));
      return db
        .select()
        .from(subjectTeacherAssignments)
        .where(conditions.length > 0 ? and(...conditions) : undefined);
    });
  }

  async assignSubjectTeacher(tenant: TenantContext, input: AssignSubjectTeacherInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        await lockTimetable(db);
        const [previous] = await db
          .select({ staffId: subjectTeacherAssignments.staffId })
          .from(subjectTeacherAssignments)
          .where(
            and(
              eq(subjectTeacherAssignments.academicYearId, input.academicYearId),
              eq(subjectTeacherAssignments.classId, input.classId),
              eq(subjectTeacherAssignments.subjectId, input.subjectId),
            ),
          );
        const [created] = await db
          .insert(subjectTeacherAssignments)
          .values({
            academicYearId: input.academicYearId,
            classId: input.classId,
            subjectId: input.subjectId,
            staffId: input.staffId,
          })
          .onConflictDoUpdate({
            target: [
              subjectTeacherAssignments.academicYearId,
              subjectTeacherAssignments.classId,
              subjectTeacherAssignments.subjectId,
            ],
            set: { staffId: input.staffId },
          })
          .returning();
        // The new teacher takes over the old one's lessons, and with them the first-period attendance.
        if (previous && previous.staffId !== input.staffId) {
          await deferClashRules(db);
          for (const table of [LIVE, DRAFT]) {
            await db
              .update(table)
              .set({ staffId: input.staffId })
              .where(
                and(
                  eq(table.classId, input.classId),
                  eq(table.subjectId, input.subjectId),
                  eq(table.staffId, previous.staffId),
                ),
              );
            await assertNoNewClashes(db, table, [input.classId]);
          }
        }
        await syncTeacherRoles(db, tenant.id, [previous?.staffId, input.staffId]);
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, 'Failed to assign subject teacher');
    }
  }

  async deleteSubjectAssignment(tenant: TenantContext, assignmentId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(subjectTeacherAssignments)
        .where(eq(subjectTeacherAssignments.id, assignmentId))
        .returning({ id: subjectTeacherAssignments.id, staffId: subjectTeacherAssignments.staffId });
      if (!deleted) throw new NotFoundError('Teacher assignment not found');
      await syncTeacherRoles(db, tenant.id, [deleted.staffId]);
      return { deleted: true as const, id: deleted.id };
    });
  }

  async getClassTimetable(tenant: TenantContext, classId: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(timetableSlots)
        .where(eq(timetableSlots.classId, classId))
        .orderBy(asc(timetableSlots.dayOfWeek), asc(timetableSlots.periodNumber)),
    );
  }

  async listStaff(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [rows, docs, accounts] = await Promise.all([
        db.select().from(staffProfiles).orderBy(asc(staffProfiles.fullName)),
        db.select().from(staffDocuments).orderBy(desc(staffDocuments.createdAt)),
        db
          .select({ id: authUsers.id, secondaryRoles: authUsers.secondaryRoles })
          .from(authUsers)
          .where(eq(authUsers.tenantId, tenant.id)),
      ]);
      const extraRoles = new Map(accounts.map((a) => [a.id, a.secondaryRoles]));
      const docsByStaff = new Map<string, Array<typeof staffDocuments.$inferSelect>>();
      for (const doc of docs) {
        const list = docsByStaff.get(doc.staffId);
        if (list) {
          list.push(doc);
        } else {
          docsByStaff.set(doc.staffId, [doc]);
        }
      }
      return rows.map((row) => {
        const staffDocs = docsByStaff.get(row.id) ?? [];
        return {
          ...row,
          secondaryRoles: extraRoles.get(row.authUserId ?? '') ?? [],
          documentsCount: staffDocs.length,
          documents: staffDocs,
        };
      });
    });
  }

  async createStaff(tenant: TenantContext, input: CreateStaffInput, actor: RoleGiver) {
    assertMayGiveRoles(actor, input.primaryRole, input.secondaryRoles);
    let authUserId: string | null = null;
    let credential: ProvisionedCredential | undefined;
    const deptPerms = input.primaryRole === 'SUB_ADMIN' ? input.departmentPermissions : [];

    if (input.createLoginAccount) {
      const provisioned = await this.provisionTenantAuthUser({
        tenantId: tenant.id,
        name: input.fullName,
        email: input.email,
        role: input.primaryRole,
        secondaryRoles: input.secondaryRoles.filter((r) => r !== input.primaryRole),
        departmentPermissions: deptPerms,
        password: input.initialPassword,
      });
      authUserId = provisioned.userId;
      credential = {
        email: input.email,
        role: input.primaryRole,
        temporaryPassword: provisioned.rawPassword,
      };
    }

    try {
      const staff = await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(staffProfiles)
          .values({
            authUserId,
            employeeCode: input.employeeCode,
            fullName: input.fullName,
            email: input.email,
            phone: input.phone ?? null,
            designation: input.designation,
            department: input.department ?? null,
            primaryRole: input.primaryRole,
            departmentPermissions: deptPerms,
            qualification: input.qualification ?? null,
            dateOfJoining: input.dateOfJoining ?? null,
            photoUrl: input.photoUrl ?? null,
            aadhaarNumber: input.aadhaarNumber ?? null,
            panNumber: input.panNumber ?? null,
          })
          .returning();
        return created!;
      });

      return { staff, credential };
    } catch (err) {
      if (authUserId) {
        await this.cleanupOrphanedAuthUsers([authUserId]);
      }
      mapPgUniqueError(err, 'Staff with this employee code or email already exists');
    }
  }

  async updateStaffPermissions(
    tenant: TenantContext,
    staffId: string,
    input: UpdateStaffPermissionsInput,
  ) {
    const updated = await withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({ id: staffProfiles.id, primaryRole: staffProfiles.primaryRole })
        .from(staffProfiles)
        .where(eq(staffProfiles.id, staffId))
        .limit(1);
      if (!existing) throw new NotFoundError('Staff member not found');
      if (existing.primaryRole !== 'SUB_ADMIN' && input.departmentPermissions.length > 0) {
        throw new BadRequestError('Manual permissions can only be configured for the Sub Admin role');
      }
      const nextPerms = existing.primaryRole === 'SUB_ADMIN' ? input.departmentPermissions : [];

      const [row] = await db
        .update(staffProfiles)
        .set({
          departmentPermissions: nextPerms,
          ...(input.department !== undefined ? { department: input.department } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(staffProfiles.id, staffId))
        .returning();
      if (!row) throw new NotFoundError('Staff member not found');
      return row;
    });

    if (updated.authUserId) {
      const saasDb = this.saasDbProvider();
      await saasDb
        .update(authUsers)
        .set({
          departmentPermissions: updated.departmentPermissions,
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(authUsers.id, updated.authUserId));
    }

    return updated;
  }

  async getStaffRoles(tenant: TenantContext, staffId: string, viewerUserId: string) {
    return withTenantDb(tenant.schemaName, (db) => loadStaffRoles(db, tenant, staffId, viewerUserId));
  }

  async setExtraRoles(
    tenant: TenantContext,
    staffId: string,
    roles: CoordinatorRole[],
    actor: SchoolMasterActor,
  ) {
    await withTenantDb(tenant.schemaName, (db) => setExtraRoles(db, tenant, staffId, roles, actor));
  }

  async deleteStaff(tenant: TenantContext, staffId: string, actor?: SchoolMasterActor) {
    const deleted = await withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select()
        .from(staffProfiles)
        .where(eq(staffProfiles.id, staffId))
        .limit(1);

      if (!existing) throw new NotFoundError('Staff member not found');

      if (actor) {
        if (existing.authUserId && existing.authUserId === actor.userId) {
          throw new BadRequestError('You cannot delete your own staff account');
        }
        if (
          existing.primaryRole === 'SCHOOL_ADMIN' &&
          !actor.effectiveRoles.includes('SCHOOL_ADMIN')
        ) {
          throw new ForbiddenError('Only a School Admin can delete another School Admin');
        }
      }

      const docRows = await db
        .select({ objectKey: staffDocuments.objectKey })
        .from(staffDocuments)
        .where(eq(staffDocuments.staffId, staffId));

      const [removed] = await db
        .delete(staffProfiles)
        .where(eq(staffProfiles.id, staffId))
        .returning({ id: staffProfiles.id, authUserId: staffProfiles.authUserId });
      return {
        ...removed!,
        objectKeys: docRows.map((d) => d.objectKey),
      };
    });

    if (deleted.objectKeys.length > 0 && this.storageService) {
      await this.storageService.deleteObjects(deleted.objectKeys);
    }

    if (deleted.authUserId) {
      await this.cleanupOrphanedAuthUsers([deleted.authUserId]);
    }

    return { deleted: true as const, id: deleted.id };
  }

  async listStudents(tenant: TenantContext, query: ListStudentsQuery, viewer?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      // Teachers get the students of their own classes, not the whole school.
      if (viewer && seesOnlyOwnStudents(viewer)) conditions.push(inOwnClasses(db, viewer.userId));
      if (query.classId) conditions.push(eq(students.classId, query.classId));
      if (query.status) conditions.push(eq(students.status, query.status));
      if (query.search) {
        const pattern = `%${query.search}%`;
        conditions.push(
          or(
            ilike(students.fullName, pattern),
            ilike(students.admissionNumber, pattern),
            ilike(students.rollNumber, pattern),
            ilike(students.parentName, pattern),
            ilike(students.parentPhone, pattern),
          ),
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const offset = (query.page - 1) * query.limit;

      const [items, totalRes] = await Promise.all([
        db
          .select()
          .from(students)
          .where(whereClause)
          // The id settles ties, so no student is on two pages or on none.
          .orderBy(asc(students.rollNumber), asc(students.fullName), asc(students.id))
          .limit(query.limit)
          .offset(offset),
        db.select({ total: count() }).from(students).where(whereClause),
      ]);

      const total = Number(totalRes[0]?.total ?? 0);
      return {
        items,
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async getStudentById(tenant: TenantContext, studentId: string, viewer?: TeachersActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select()
        .from(students)
        .where(
          and(
            eq(students.id, studentId),
            viewer && seesOnlyOwnStudents(viewer) ? inOwnClasses(db, viewer.userId) : undefined,
          ),
        )
        .limit(1);
      if (!row) {
        throw new NotFoundError('Student not found');
      }
      return row;
    });
  }

  async createStudent(tenant: TenantContext, input: CreateStudentInput) {
    const credentials: ProvisionedCredential[] = [];
    const newlyCreatedAuthUserIds: string[] = [];
    let studentAuthUserId: string | null = null;
    let parentAuthUserId: string | null = null;

    try {
      if (input.createStudentLogin) {
        if (!input.studentEmail) {
          throw new BadRequestError('studentEmail is required when createStudentLogin is true');
        }
        const res = await this.provisionTenantAuthUser({
          tenantId: tenant.id,
          name: input.fullName,
          email: input.studentEmail,
          role: 'STUDENT',
          secondaryRoles: [],
          password: input.studentPassword,
        });
        studentAuthUserId = res.userId;
        newlyCreatedAuthUserIds.push(res.userId);
        credentials.push({
          email: input.studentEmail,
          role: 'STUDENT',
          temporaryPassword: res.rawPassword,
        });
      }

      if (input.createParentLogin) {
        if (!input.parentEmail) {
          throw new BadRequestError('parentEmail is required when createParentLogin is true');
        }
        const res = await this.provisionTenantAuthUser({
          tenantId: tenant.id,
          name: input.parentName,
          email: input.parentEmail,
          role: 'PARENT',
          secondaryRoles: [],
          password: input.parentPassword,
          reuseExistingParentInTenant: true,
        });
        parentAuthUserId = res.userId;
        if (res.created) {
          newlyCreatedAuthUserIds.push(res.userId);
          credentials.push({
            email: input.parentEmail,
            role: 'PARENT',
            temporaryPassword: res.rawPassword,
          });
        }
      }

      const student = await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(students)
          .values({
            authUserId: studentAuthUserId,
            admissionNumber: input.admissionNumber,
            rollNumber: input.rollNumber ?? null,
            fullName: input.fullName,
            dateOfBirth: input.dateOfBirth ?? null,
            gender: input.gender ?? null,
            bloodGroup: input.bloodGroup ?? null,
            photoUrl: input.photoUrl ?? null,
            classId: input.classId ?? null,
            parentName: input.parentName,
            parentPhone: input.parentPhone,
            parentEmail: input.parentEmail ?? null,
            parentAuthUserId,
            address: input.address ?? null,
          })
          .returning();
        return created!;
      });

      return { student, credentials };
    } catch (err) {
      if (newlyCreatedAuthUserIds.length > 0) {
        await this.cleanupOrphanedAuthUsers(newlyCreatedAuthUserIds);
      }
      mapPgUniqueError(err, `Student with admission number '${input.admissionNumber}' already exists`);
    }
  }

  async updateStudent(tenant: TenantContext, studentId: string, input: UpdateStudentInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [updated] = await db
          .update(students)
          .set({
            ...input,
            updatedAt: new Date(),
          })
          .where(eq(students.id, studentId))
          .returning();
        if (!updated) {
          throw new NotFoundError('Student not found');
        }
        return updated;
      });
    } catch (err) {
      mapPgUniqueError(err, 'Another student already has this admission number');
    }
  }

  async deleteStudent(tenant: TenantContext, studentId: string) {
    const removedInfo = await withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select({
          id: students.id,
          authUserId: students.authUserId,
          parentAuthUserId: students.parentAuthUserId,
        })
        .from(students)
        .where(eq(students.id, studentId))
        .limit(1);

      if (!existing) throw new NotFoundError('Student not found');

      const objectKeys = await collectHomeworkFileKeys(
        db,
        eq(homeworkSubmissions.studentId, studentId),
      );
      await db.delete(students).where(eq(students.id, studentId));

      let shouldDeleteParentAuth = false;
      if (existing.parentAuthUserId) {
        const [remainingSiblings] = await db
          .select({ total: count() })
          .from(students)
          .where(eq(students.parentAuthUserId, existing.parentAuthUserId));
        shouldDeleteParentAuth = Number(remainingSiblings?.total ?? 0) === 0;
      }

      return {
        id: existing.id,
        authUserId: existing.authUserId,
        parentAuthUserId: shouldDeleteParentAuth ? existing.parentAuthUserId : null,
        objectKeys,
      };
    });
    await this.storageService?.deleteObjects(removedInfo.objectKeys);

    const authIdsToClean = [removedInfo.authUserId, removedInfo.parentAuthUserId].filter(
      (id): id is string => Boolean(id),
    );
    if (authIdsToClean.length > 0) {
      await this.cleanupOrphanedAuthUsers(authIdsToClean);
    }

    return { deleted: true as const, id: removedInfo.id };
  }

  async listAnnouncements(tenant: TenantContext, viewerRole: Role, actor?: SchoolMasterActor) {
    const canManageAnnouncements =
      viewerRole === 'SCHOOL_ADMIN' ||
      viewerRole === 'SUPER_ADMIN' ||
      (actor
        ? hasPermission(
            actor.effectiveRoles,
            'school:announcements:manage',
            actor.departmentPermissions ?? [],
          )
        : false);

    const allowedAudiences: string[] | null = canManageAnnouncements
      ? null
      : viewerRole === 'CLASS_TEACHER' || viewerRole === 'SUBJECT_TEACHER'
        ? ['all', 'teachers', 'staff']
        : viewerRole === 'VAN_DRIVER'
          ? ['all', 'drivers', 'staff']
          : viewerRole === 'HR' ||
              viewerRole === 'ACCOUNTS_STAFF' ||
              viewerRole === 'ACADEMIC_COORDINATOR' ||
              viewerRole === 'EXAM_COORDINATOR' ||
              viewerRole === 'SUB_ADMIN'
            ? ['all', 'staff']
            : viewerRole === 'STUDENT'
              ? ['all', 'students']
              : ['all', 'parents'];

    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];

      if (allowedAudiences) {
        conditions.push(inArray(announcements.targetAudience, allowedAudiences));
        // Hide expired notices from regular recipients
        conditions.push(
          or(isNull(announcements.expiresAt), gt(announcements.expiresAt, new Date())),
        );
      }

      // Filter class-targeted notices for students and parents
      if (!canManageAnnouncements && actor) {
        if (viewerRole === 'STUDENT') {
          const [stu] = await db
            .select({ classId: students.classId })
            .from(students)
            .where(eq(students.authUserId, actor.userId))
            .limit(1);
          if (stu?.classId) {
            conditions.push(
              or(isNull(announcements.targetClassId), eq(announcements.targetClassId, stu.classId)),
            );
          } else {
            conditions.push(isNull(announcements.targetClassId));
          }
        } else if (viewerRole === 'PARENT') {
          const childrenRows = await db
            .select({ classId: students.classId })
            .from(students)
            .where(eq(students.parentAuthUserId, actor.userId));
          const classIds = childrenRows
            .map((c) => c.classId)
            .filter((id): id is string => Boolean(id));
          if (classIds.length > 0) {
            conditions.push(
              or(
                isNull(announcements.targetClassId),
                inArray(announcements.targetClassId, classIds),
              ),
            );
          } else {
            conditions.push(isNull(announcements.targetClassId));
          }
        }
      }

      const rows = await db
        .select()
        .from(announcements)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(announcements.publishedAt))
        .limit(50);

      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        body: row.body,
        category: row.category,
        targetAudience: row.targetAudience,
        targetClassId: row.targetClassId,
        publishedAt: row.publishedAt.toISOString(),
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      }));
    });
  }

  async createAnnouncement(
    tenant: TenantContext,
    input: CreateAnnouncementInput,
    publishedByUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(announcements)
        .values({
          title: input.title,
          body: input.body,
          category: input.category,
          targetAudience: input.targetAudience,
          targetClassId: input.targetClassId ?? null,
          publishedByUserId,
          expiresAt: input.expiresAt ?? null,
        })
        .returning();

      const row = created!;
      return {
        id: row.id,
        title: row.title,
        body: row.body,
        category: row.category,
        targetAudience: row.targetAudience,
        targetClassId: row.targetClassId,
        publishedAt: row.publishedAt.toISOString(),
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      };
    });
  }

  async deleteAnnouncement(tenant: TenantContext, announcementId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(announcements)
        .where(eq(announcements.id, announcementId))
        .returning({ id: announcements.id });
      if (!deleted) throw new NotFoundError('Announcement not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  private async provisionTenantAuthUser(params: {
    tenantId: string;
    name: string;
    email: string;
    role: Role;
    secondaryRoles: Role[];
    departmentPermissions?: string[];
    password?: string;
    reuseExistingParentInTenant?: boolean;
  }): Promise<{ userId: string; rawPassword: string; created: boolean }> {
    const saasDb = this.saasDbProvider();
    const existing = await saasDb
      .select({
        id: authUsers.id,
        tenantId: authUsers.tenantId,
        role: authUsers.role,
      })
      .from(authUsers)
      .where(eq(authUsers.email, params.email))
      .limit(1);

    if (existing[0]) {
      if (
        params.reuseExistingParentInTenant &&
        params.role === 'PARENT' &&
        existing[0].tenantId === params.tenantId &&
        existing[0].role === 'PARENT'
      ) {
        return { userId: existing[0].id, rawPassword: '', created: false };
      }
      throw new ConflictError(`An account with email '${params.email}' already exists`);
    }

    const userId = crypto.randomUUID();
    const rawPassword = params.password ?? generateTempPassword();
    const passwordHash = await hashPassword(rawPassword);

    await saasDb.transaction(async (tx) => {
      await tx.insert(authUsers).values({
        id: userId,
        name: params.name,
        email: params.email,
        emailVerified: true,
        role: params.role,
        secondaryRoles: params.secondaryRoles,
        departmentPermissions: params.departmentPermissions ?? [],
        tenantId: params.tenantId,
        isActive: true,
      });

      await tx.insert(authAccounts).values({
        id: crypto.randomUUID(),
        accountId: userId,
        providerId: 'credential',
        userId,
        password: passwordHash,
      });
    });

    return { userId, rawPassword, created: true };
  }

  private async cleanupOrphanedAuthUsers(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    try {
      const saasDb = this.saasDbProvider();
      await saasDb.delete(authUsers).where(inArray(authUsers.id, userIds));
    } catch {
      // Best-effort compensating rollback; preserve original error
    }
  }
}
