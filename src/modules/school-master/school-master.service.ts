import crypto from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { Role } from '../../auth/roles.js';
import { getSaasDb, type SaasDb } from '../../db/client.js';
import { authAccounts, authUsers } from '../../db/schemas/saas.schema.js';
import {
  academicYears,
  announcements,
  attendanceRecords,
  classes,
  staffProfiles,
  studentFeeLedgers,
  students,
  subjects,
  subjectTeacherAssignments,
  timetableSlots,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import type {
  AssignSubjectTeacherInput,
  CreateAcademicYearInput,
  CreateAnnouncementInput,
  CreateClassInput,
  CreateStaffInput,
  CreateStudentInput,
  CreateSubjectInput,
  ListStudentsQuery,
  ReplaceTimetableInput,
  UpdateStudentInput,
} from './school-master.schemas.js';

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

export interface SchoolMasterService {
  getDashboard(tenant: TenantContext): Promise<SchoolDashboardSummary>;

  // Academic Years
  listAcademicYears(tenant: TenantContext): Promise<Array<typeof academicYears.$inferSelect>>;
  createAcademicYear(
    tenant: TenantContext,
    input: CreateAcademicYearInput,
  ): Promise<typeof academicYears.$inferSelect>;

  // Classes & Sections
  listClasses(
    tenant: TenantContext,
    academicYearId?: string,
  ): Promise<Array<typeof classes.$inferSelect>>;
  createClass(tenant: TenantContext, input: CreateClassInput): Promise<typeof classes.$inferSelect>;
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
  listSubjectAssignments(
    tenant: TenantContext,
    filters: { classId?: string; staffId?: string },
  ): Promise<Array<typeof subjectTeacherAssignments.$inferSelect>>;
  assignSubjectTeacher(
    tenant: TenantContext,
    input: AssignSubjectTeacherInput,
  ): Promise<typeof subjectTeacherAssignments.$inferSelect>;

  // Timetable
  getClassTimetable(
    tenant: TenantContext,
    classId: string,
  ): Promise<Array<typeof timetableSlots.$inferSelect>>;
  replaceClassTimetable(
    tenant: TenantContext,
    classId: string,
    input: ReplaceTimetableInput,
  ): Promise<Array<typeof timetableSlots.$inferSelect>>;

  // Staff
  listStaff(tenant: TenantContext): Promise<Array<typeof staffProfiles.$inferSelect>>;
  createStaff(
    tenant: TenantContext,
    input: CreateStaffInput,
  ): Promise<{
    staff: typeof staffProfiles.$inferSelect;
    credential?: ProvisionedCredential;
  }>;

  // Students
  listStudents(
    tenant: TenantContext,
    query: ListStudentsQuery,
  ): Promise<{
    items: Array<typeof students.$inferSelect>;
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>;
  getStudentById(
    tenant: TenantContext,
    studentId: string,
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

  // Announcements
  listAnnouncements(
    tenant: TenantContext,
    viewerRole: Role,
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
}

function generateTempPassword(): string {
  return `Usr@${crypto.randomBytes(8).toString('base64url')}7`;
}

function mapPgUniqueError(err: unknown, conflictMessage: string): never {
  const code = (err as { code?: string })?.code;
  if (code === '23505') {
    throw new ConflictError(conflictMessage);
  }
  if (code === '23503') {
    throw new BadRequestError('Referenced academic year, class, subject, or staff does not exist');
  }
  throw err;
}

export class PgSchoolMasterService implements SchoolMasterService {
  constructor(private readonly saasDbProvider: () => SaasDb = getSaasDb) {}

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

  async listClasses(tenant: TenantContext, academicYearId?: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(classes)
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
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, `Class ${input.gradeName}-${input.section} already exists for this academic year`);
    }
  }

  async assignClassTeacher(tenant: TenantContext, classId: string, staffId: string | null) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [updated] = await db
          .update(classes)
          .set({ classTeacherStaffId: staffId, updatedAt: new Date() })
          .where(eq(classes.id, classId))
          .returning();
        if (!updated) {
          throw new NotFoundError('Class not found');
        }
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
        return created!;
      });
    } catch (err) {
      mapPgUniqueError(err, 'Failed to assign subject teacher');
    }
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

  async replaceClassTimetable(
    tenant: TenantContext,
    classId: string,
    input: ReplaceTimetableInput,
  ) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [cls] = await db
          .select({ id: classes.id })
          .from(classes)
          .where(eq(classes.id, classId))
          .limit(1);
        if (!cls) {
          throw new NotFoundError('Class not found');
        }

        await db.delete(timetableSlots).where(eq(timetableSlots.classId, classId));

        if (input.slots.length === 0) {
          return [];
        }

        return db
          .insert(timetableSlots)
          .values(
            input.slots.map((slot) => ({
              classId,
              subjectId: slot.subjectId,
              staffId: slot.staffId,
              dayOfWeek: slot.dayOfWeek,
              periodNumber: slot.periodNumber,
              startTime: slot.startTime,
              endTime: slot.endTime,
              roomNumber: slot.roomNumber ?? null,
            })),
          )
          .returning();
      });
    } catch (err) {
      mapPgUniqueError(err, 'Duplicate timetable slot for the same day and period');
    }
  }

  async listStaff(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(staffProfiles).orderBy(asc(staffProfiles.fullName)),
    );
  }

  async createStaff(tenant: TenantContext, input: CreateStaffInput) {
    let authUserId: string | null = null;
    let credential: ProvisionedCredential | undefined;

    if (input.createLoginAccount) {
      const provisioned = await this.provisionTenantAuthUser({
        tenantId: tenant.id,
        name: input.fullName,
        email: input.email,
        role: input.primaryRole,
        secondaryRoles: input.secondaryRoles.filter((r) => r !== input.primaryRole),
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
            primaryRole: input.primaryRole,
            qualification: input.qualification ?? null,
            dateOfJoining: input.dateOfJoining ?? null,
            photoUrl: input.photoUrl ?? null,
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

  async listStudents(tenant: TenantContext, query: ListStudentsQuery) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (query.classId) conditions.push(eq(students.classId, query.classId));
      if (query.status) conditions.push(eq(students.status, query.status));
      if (query.search) {
        const pattern = `%${query.search}%`;
        conditions.push(
          or(
            ilike(students.fullName, pattern),
            ilike(students.admissionNumber, pattern),
            ilike(students.rollNumber, pattern),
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
          .orderBy(asc(students.rollNumber), asc(students.fullName))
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

  async getStudentById(tenant: TenantContext, studentId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select()
        .from(students)
        .where(eq(students.id, studentId))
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
      mapPgUniqueError(err, 'Unable to update student');
    }
  }

  async listAnnouncements(tenant: TenantContext, viewerRole: Role) {
    const allowedAudiences: string[] | null =
      viewerRole === 'SCHOOL_ADMIN' || viewerRole === 'SUPER_ADMIN'
        ? null
        : viewerRole === 'CLASS_TEACHER' || viewerRole === 'SUBJECT_TEACHER'
          ? ['all', 'teachers']
          : viewerRole === 'STUDENT'
            ? ['all', 'students']
            : ['all', 'parents'];

    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select()
        .from(announcements)
        .where(
          allowedAudiences ? inArray(announcements.targetAudience, allowedAudiences) : undefined,
        )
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

  private async provisionTenantAuthUser(params: {
    tenantId: string;
    name: string;
    email: string;
    role: Role;
    secondaryRoles: Role[];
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
