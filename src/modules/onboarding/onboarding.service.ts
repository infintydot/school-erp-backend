import crypto from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Role } from '../../auth/roles.js';
import { getSaasDb, type SaasDb } from '../../db/client.js';
import { authAccounts, authUsers } from '../../db/schemas/saas.schema.js';
import {
  classes,
  onboardingInvites,
  onboardingRequests,
  staffProfiles,
  students,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';
import type {
  ProvisionedCredential,
  SchoolMasterService,
} from '../school-master/school-master.service.js';
import { assertMayGiveRoles, syncTeacherRoles, type RoleGiver } from '../school-master/staff-roles.js';
import type {
  BulkStaffImportInput,
  BulkStudentsImportInput,
  CreateInviteInput,
  ListRequestsQuery,
  ReviewOnboardingRequestInput,
  StaffSelfRegisterInput,
  StudentSelfRegisterInput,
} from './onboarding.schemas.js';

export interface PublicInviteInfo {
  code: string;
  targetType: 'staff' | 'student';
  label: string;
  schoolName: string;
  schoolSlug: string;
  classId: string | null;
  className: string | null;
  defaultRole: string | null;
  expiresAt: string | null;
}

export interface SerializedInvite {
  id: string;
  code: string;
  targetType: 'staff' | 'student';
  label: string;
  classId: string | null;
  className: string | null;
  defaultRole: string | null;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface SerializedOnboardingRequest {
  id: string;
  inviteId: string | null;
  targetType: 'staff' | 'student';
  classId: string | null;
  className: string | null;
  status: 'pending' | 'approved' | 'rejected';
  applicantName: string;
  applicantEmail: string | null;
  payload: Record<string, unknown>;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface BulkStaffImportResult {
  total: number;
  createdCount: number;
  failedCount: number;
  created: Array<{
    rowNumber: number;
    employeeCode: string;
    fullName: string;
    email: string;
    temporaryPassword?: string;
  }>;
  errors: Array<{
    rowNumber: number;
    identifier: string;
    message: string;
  }>;
}

export interface BulkStudentsImportResult {
  total: number;
  createdCount: number;
  failedCount: number;
  created: Array<{
    rowNumber: number;
    admissionNumber: string;
    fullName: string;
    credentials: ProvisionedCredential[];
  }>;
  errors: Array<{
    rowNumber: number;
    identifier: string;
    message: string;
  }>;
}

export interface OnboardingActor extends RoleGiver {
  userId: string;
}

export interface OnboardingService {
  createInvite(
    tenant: TenantContext,
    input: CreateInviteInput,
    actor: OnboardingActor,
  ): Promise<SerializedInvite>;
  listInvites(tenant: TenantContext, actor: OnboardingActor): Promise<SerializedInvite[]>;
  revokeInvite(
    tenant: TenantContext,
    inviteId: string,
    actor: OnboardingActor,
  ): Promise<SerializedInvite>;
  deleteInvite(tenant: TenantContext, inviteId: string): Promise<{ deleted: true; id: string }>;
  getPublicInvite(tenant: TenantContext, code: string): Promise<PublicInviteInfo>;
  registerViaInvite(
    tenant: TenantContext,
    code: string,
    rawBody: unknown,
  ): Promise<SerializedOnboardingRequest>;
  listRequests(
    tenant: TenantContext,
    query: ListRequestsQuery,
    actor: OnboardingActor,
  ): Promise<SerializedOnboardingRequest[]>;
  reviewRequest(
    tenant: TenantContext,
    requestId: string,
    input: ReviewOnboardingRequestInput,
    actor: OnboardingActor,
  ): Promise<SerializedOnboardingRequest>;
  bulkApproveRequests(
    tenant: TenantContext,
    requestIds: string[],
    actor: OnboardingActor,
  ): Promise<{ approvedIds: string[]; failed: Array<{ id: string; message: string }> }>;
  bulkImportStaff(
    tenant: TenantContext,
    input: BulkStaffImportInput,
    actor: RoleGiver,
  ): Promise<BulkStaffImportResult>;
  bulkImportStudents(
    tenant: TenantContext,
    input: BulkStudentsImportInput,
  ): Promise<BulkStudentsImportResult>;
}

function generateInviteCode(targetType: 'staff' | 'student'): string {
  const prefix = targetType === 'staff' ? 'STF' : 'STU';
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${rand}`;
}

function generateAutoCode(prefix: string): string {
  const yr = new Date().getFullYear();
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${yr}-${rand}`;
}

function normalizeClassKey(raw: string): string {
  return raw.toLowerCase().replace(/^grade\s+/i, '').replace(/\s+/g, '').trim();
}

export class PgOnboardingService implements OnboardingService {
  constructor(
    private readonly schoolMasterService: SchoolMasterService,
    private readonly saasDbProvider: () => SaasDb = getSaasDb,
  ) {}

  async createInvite(
    tenant: TenantContext,
    input: CreateInviteInput,
    actor: OnboardingActor,
  ): Promise<SerializedInvite> {
    const isAdmin =
      actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN');
    if (input.targetType === 'staff' && !isAdmin) {
      throw new ForbiddenError('Only School Admins can generate staff invite links');
    }
    if (input.targetType === 'staff') assertMayGiveRoles(actor, input.defaultRole ?? 'SUBJECT_TEACHER');

    const code = generateInviteCode(input.targetType);
    const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);

    return withTenantDb(tenant.schemaName, async (db) => {
      let className: string | null = null;
      if (input.classId) {
        const [cls] = await db
          .select({ gradeName: classes.gradeName, section: classes.section })
          .from(classes)
          .where(eq(classes.id, input.classId))
          .limit(1);
        if (!cls) throw new BadRequestError('Selected class does not exist');
        className = `Grade ${cls.gradeName}-${cls.section}`;
      }

      const [created] = await db
        .insert(onboardingInvites)
        .values({
          code,
          targetType: input.targetType,
          label: input.label,
          classId: input.targetType === 'student' ? (input.classId ?? null) : null,
          defaultRole:
            input.targetType === 'staff'
              ? (input.defaultRole ?? 'SUBJECT_TEACHER')
              : null,
          maxUses: input.maxUses ?? null,
          expiresAt,
          isActive: true,
          createdByUserId: actor.userId,
        })
        .returning();

      return this.serializeInvite(created!, className);
    });
  }

  async listInvites(tenant: TenantContext, actor: OnboardingActor): Promise<SerializedInvite[]> {
    const isAdmin =
      actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN');

    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db
        .select({
          invite: onboardingInvites,
          gradeName: classes.gradeName,
          section: classes.section,
        })
        .from(onboardingInvites)
        .leftJoin(classes, eq(onboardingInvites.classId, classes.id))
        .where(isAdmin ? undefined : eq(onboardingInvites.targetType, 'student'))
        .orderBy(desc(onboardingInvites.createdAt))
        .limit(100);

      return rows.map((r) =>
        this.serializeInvite(
          r.invite,
          r.gradeName ? `Grade ${r.gradeName}-${r.section ?? ''}` : null,
        ),
      );
    });
  }

  async revokeInvite(
    tenant: TenantContext,
    inviteId: string,
    actor: OnboardingActor,
  ): Promise<SerializedInvite> {
    const isAdmin =
      actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN');

    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select()
        .from(onboardingInvites)
        .where(eq(onboardingInvites.id, inviteId))
        .limit(1);

      if (!existing) throw new NotFoundError('Invite link not found');
      if (!isAdmin && existing.targetType !== 'student') {
        throw new ForbiddenError('Only School Admins can revoke staff invites');
      }

      const [updated] = await db
        .update(onboardingInvites)
        .set({ isActive: false })
        .where(eq(onboardingInvites.id, inviteId))
        .returning();

      return this.serializeInvite(updated!, null);
    });
  }

  async deleteInvite(tenant: TenantContext, inviteId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(onboardingInvites)
        .where(eq(onboardingInvites.id, inviteId))
        .returning({ id: onboardingInvites.id });
      if (!deleted) throw new NotFoundError('Invite link not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  async getPublicInvite(tenant: TenantContext, code: string): Promise<PublicInviteInfo> {
    const normalized = code.trim().toUpperCase();
    return withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select({
          invite: onboardingInvites,
          gradeName: classes.gradeName,
          section: classes.section,
        })
        .from(onboardingInvites)
        .leftJoin(classes, eq(onboardingInvites.classId, classes.id))
        .where(eq(onboardingInvites.code, normalized))
        .limit(1);

      if (!row) throw new NotFoundError('Invite code not found');
      this.assertInviteUsable(row.invite);

      return {
        code: row.invite.code,
        targetType: row.invite.targetType as 'staff' | 'student',
        label: row.invite.label,
        schoolName: tenant.name,
        schoolSlug: tenant.slug,
        classId: row.invite.classId,
        className: row.gradeName ? `Grade ${row.gradeName}-${row.section ?? ''}` : null,
        defaultRole: row.invite.defaultRole,
        expiresAt: row.invite.expiresAt ? row.invite.expiresAt.toISOString() : null,
      };
    });
  }

  async registerViaInvite(
    tenant: TenantContext,
    code: string,
    rawBody: unknown,
  ): Promise<SerializedOnboardingRequest> {
    const normalized = code.trim().toUpperCase();

    // Dynamic import of schemas to validate according to invite.targetType
    const { staffSelfRegisterSchema, studentSelfRegisterSchema } = await import(
      './onboarding.schemas.js'
    );

    // 1. Validate invite first inside tenant DB
    const invite = await withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select()
        .from(onboardingInvites)
        .where(eq(onboardingInvites.code, normalized))
        .limit(1);
      if (!row) throw new NotFoundError('Invite code not found');
      this.assertInviteUsable(row);
      return row;
    });

    // 2. Validate payload & pre-hash passwords outside the DB transaction
    let applicantName = '';
    let applicantEmail: string | null = null;
    let payload: Record<string, unknown> = {};
    let passwordHash: string | null = null;
    let secondaryPasswordHash: string | null = null;

    if (invite.targetType === 'staff') {
      const parsed: StaffSelfRegisterInput = staffSelfRegisterSchema.parse(rawBody);
      applicantName = parsed.fullName;
      applicantEmail = parsed.email;
      passwordHash = await hashPassword(parsed.password);
      payload = {
        fullName: parsed.fullName,
        email: parsed.email,
        phone: parsed.phone ?? null,
        employeeCode: parsed.employeeCode ?? null,
        designation: parsed.designation,
        qualification: parsed.qualification ?? null,
        teachingSubject: parsed.teachingSubject ?? null,
        primaryRole: invite.defaultRole ?? 'SUBJECT_TEACHER',
      };
    } else {
      const parsed: StudentSelfRegisterInput = studentSelfRegisterSchema.parse(rawBody);
      applicantName = parsed.fullName;
      applicantEmail = parsed.parentEmail;
      secondaryPasswordHash = await hashPassword(parsed.parentPassword);
      if (parsed.studentEmail && parsed.studentPassword) {
        passwordHash = await hashPassword(parsed.studentPassword);
      }
      payload = {
        fullName: parsed.fullName,
        admissionNumber: parsed.admissionNumber ?? null,
        rollNumber: parsed.rollNumber ?? null,
        dateOfBirth: parsed.dateOfBirth ?? null,
        gender: parsed.gender ?? null,
        bloodGroup: parsed.bloodGroup ?? null,
        address: parsed.address ?? null,
        parentName: parsed.parentName,
        parentPhone: parsed.parentPhone,
        parentEmail: parsed.parentEmail,
        studentEmail: parsed.studentEmail ?? null,
      };
    }

    // 3. Persist pending request & increment invite usage atomically
    return withTenantDb(tenant.schemaName, async (db) => {
      // Re-check maxUses atomically inside the transaction
      const [freshInvite] = await db
        .select()
        .from(onboardingInvites)
        .where(eq(onboardingInvites.id, invite.id))
        .limit(1);
      if (!freshInvite) throw new NotFoundError('Invite code not found');
      this.assertInviteUsable(freshInvite);

      await db
        .update(onboardingInvites)
        .set({ usedCount: sql`${onboardingInvites.usedCount} + 1` })
        .where(eq(onboardingInvites.id, invite.id));

      const [created] = await db
        .insert(onboardingRequests)
        .values({
          inviteId: invite.id,
          targetType: invite.targetType,
          classId: invite.classId ?? null,
          status: 'pending',
          applicantName,
          applicantEmail,
          payload,
          passwordHash,
          secondaryPasswordHash,
        })
        .returning();

      return this.serializeRequest(created!, null);
    });
  }

  async listRequests(
    tenant: TenantContext,
    query: ListRequestsQuery,
    actor: OnboardingActor,
  ): Promise<SerializedOnboardingRequest[]> {
    const isAdmin =
      actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN');
    if (!isAdmin && query.targetType === 'staff') {
      throw new ForbiddenError('Only School Admins can review staff onboarding requests');
    }

    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (isAdmin) {
        if (query.targetType) conditions.push(eq(onboardingRequests.targetType, query.targetType));
      } else {
        conditions.push(eq(onboardingRequests.targetType, 'student'));
      }
      if (query.status) conditions.push(eq(onboardingRequests.status, query.status));
      if (query.classId) conditions.push(eq(onboardingRequests.classId, query.classId));

      const rows = await db
        .select({
          req: onboardingRequests,
          gradeName: classes.gradeName,
          section: classes.section,
        })
        .from(onboardingRequests)
        .leftJoin(classes, eq(onboardingRequests.classId, classes.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(onboardingRequests.createdAt))
        .limit(200);

      return rows.map((r) =>
        this.serializeRequest(
          r.req,
          r.gradeName ? `Grade ${r.gradeName}-${r.section ?? ''}` : null,
        ),
      );
    });
  }

  async reviewRequest(
    tenant: TenantContext,
    requestId: string,
    input: ReviewOnboardingRequestInput,
    actor: OnboardingActor,
  ): Promise<SerializedOnboardingRequest> {
    const isAdmin =
      actor.effectiveRoles.includes('SCHOOL_ADMIN') || actor.effectiveRoles.includes('SUB_ADMIN');

    const reqRow = await withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select()
        .from(onboardingRequests)
        .where(eq(onboardingRequests.id, requestId))
        .limit(1);
      if (!row) throw new NotFoundError('Onboarding request not found');
      return row;
    });

    if (reqRow.targetType === 'staff' && !isAdmin) {
      throw new ForbiddenError('Only School Admins can approve or reject staff requests');
    }
    if (reqRow.status !== 'pending') {
      throw new ConflictError(`This onboarding request has already been ${reqRow.status}`);
    }

    if (input.decision === 'rejected') {
      return withTenantDb(tenant.schemaName, async (db) => {
        const [updated] = await db
          .update(onboardingRequests)
          .set({
            status: 'rejected',
            rejectionReason: input.rejectionReason ?? 'Declined during verification',
            reviewedByUserId: actor.userId,
            reviewedAt: new Date(),
          })
          .where(eq(onboardingRequests.id, requestId))
          .returning();
        return this.serializeRequest(updated!, null);
      });
    }

    // --- Approval: Provision real account(s) + tenant profile atomically ---
    const newlyCreatedAuthIds: string[] = [];
    const p = reqRow.payload as Record<string, unknown>;

    try {
      if (reqRow.targetType === 'staff') {
        const email = String(p.email ?? reqRow.applicantEmail ?? '').toLowerCase();
        const fullName = String(p.fullName ?? reqRow.applicantName);
        const primaryRole = (input.primaryRole ??
          (typeof p.primaryRole === 'string' ? p.primaryRole : 'SUBJECT_TEACHER')) as Role;
        const secondaryRoles = (input.secondaryRoles ?? []).filter((r) => r !== primaryRole);
        assertMayGiveRoles(actor, primaryRole, secondaryRoles);
        const employeeCode =
          input.employeeCode ??
          (typeof p.employeeCode === 'string' && p.employeeCode.trim()
            ? p.employeeCode.trim()
            : generateAutoCode('EMP'));

        const authUserId = await this.createPrehashedAuthUser({
          tenantId: tenant.id,
          name: fullName,
          email,
          role: primaryRole,
          secondaryRoles,
          passwordHash: reqRow.passwordHash,
        });
        newlyCreatedAuthIds.push(authUserId);

        const finalClassId = input.classId !== undefined ? input.classId : reqRow.classId;

        return await withTenantDb(tenant.schemaName, async (db) => {
          const [createdStaff] = await db
            .insert(staffProfiles)
            .values({
              authUserId,
              employeeCode,
              fullName,
              email,
              phone: typeof p.phone === 'string' ? p.phone : null,
              designation: typeof p.designation === 'string' ? p.designation : 'Teacher',
              primaryRole,
              qualification: typeof p.qualification === 'string' ? p.qualification : null,
            })
            .returning({ id: staffProfiles.id });

          if (primaryRole === 'CLASS_TEACHER' && finalClassId && createdStaff) {
            const [previous] = await db
              .select({ staffId: classes.classTeacherStaffId })
              .from(classes)
              .where(eq(classes.id, finalClassId))
              .for('update');
            await db
              .update(classes)
              .set({ classTeacherStaffId: createdStaff.id, updatedAt: new Date() })
              .where(eq(classes.id, finalClassId));
            await syncTeacherRoles(db, tenant.id, [previous?.staffId]);
          }

          const [updated] = await db
            .update(onboardingRequests)
            .set({
              status: 'approved',
              classId: finalClassId,
              reviewedByUserId: actor.userId,
              reviewedAt: new Date(),
              passwordHash: null,
              secondaryPasswordHash: null,
            })
            .where(eq(onboardingRequests.id, requestId))
            .returning();

          return this.serializeRequest(updated!, null);
        });
      } else {
        // Student + Parent approval
        const fullName = String(p.fullName ?? reqRow.applicantName);
        const parentName = String(p.parentName ?? 'Parent');
        const parentPhone = String(p.parentPhone ?? '');
        const parentEmail = String(p.parentEmail ?? reqRow.applicantEmail ?? '').toLowerCase();
        const studentEmail =
          typeof p.studentEmail === 'string' && p.studentEmail.trim()
            ? p.studentEmail.trim().toLowerCase()
            : null;

        const admissionNumber =
          input.admissionNumber ??
          (typeof p.admissionNumber === 'string' && p.admissionNumber.trim()
            ? p.admissionNumber.trim()
            : generateAutoCode('ADM'));
        const rollNumber =
          input.rollNumber !== undefined
            ? input.rollNumber
            : typeof p.rollNumber === 'string'
              ? p.rollNumber
              : null;
        const finalClassId = input.classId !== undefined ? input.classId : reqRow.classId;

        let studentAuthUserId: string | null = null;
        if (studentEmail && reqRow.passwordHash) {
          studentAuthUserId = await this.createPrehashedAuthUser({
            tenantId: tenant.id,
            name: fullName,
            email: studentEmail,
            role: 'STUDENT',
            secondaryRoles: [],
            passwordHash: reqRow.passwordHash,
          });
          newlyCreatedAuthIds.push(studentAuthUserId);
        }

        const parentRes = await this.createOrReusePrehashedParent({
          tenantId: tenant.id,
          name: parentName,
          email: parentEmail,
          passwordHash: reqRow.secondaryPasswordHash,
        });
        if (parentRes.created) {
          newlyCreatedAuthIds.push(parentRes.userId);
        }

        return await withTenantDb(tenant.schemaName, async (db) => {
          await db.insert(students).values({
            authUserId: studentAuthUserId,
            admissionNumber,
            rollNumber,
            fullName,
            dateOfBirth: typeof p.dateOfBirth === 'string' ? p.dateOfBirth : null,
            gender: typeof p.gender === 'string' ? p.gender : null,
            bloodGroup: typeof p.bloodGroup === 'string' ? p.bloodGroup : null,
            classId: finalClassId,
            parentName,
            parentPhone,
            parentEmail,
            parentAuthUserId: parentRes.userId,
            address: typeof p.address === 'string' ? p.address : null,
          });

          const [updated] = await db
            .update(onboardingRequests)
            .set({
              status: 'approved',
              classId: finalClassId,
              reviewedByUserId: actor.userId,
              reviewedAt: new Date(),
              passwordHash: null,
              secondaryPasswordHash: null,
            })
            .where(eq(onboardingRequests.id, requestId))
            .returning();

          return this.serializeRequest(updated!, null);
        });
      }
    } catch (err) {
      if (newlyCreatedAuthIds.length > 0) {
        try {
          const saasDb = this.saasDbProvider();
          await saasDb.delete(authUsers).where(inArray(authUsers.id, newlyCreatedAuthIds));
        } catch {
          // Best-effort compensating rollback
        }
      }
      const code = pgErrorCode(err);
      if (code === '23505') {
        throw new ConflictError(
          'A record with this email, employee code, or admission number already exists',
        );
      }
      throw err;
    }
  }

  async bulkApproveRequests(
    tenant: TenantContext,
    requestIds: string[],
    actor: OnboardingActor,
  ): Promise<{ approvedIds: string[]; failed: Array<{ id: string; message: string }> }> {
    const approvedIds: string[] = [];
    const failed: Array<{ id: string; message: string }> = [];

    for (const id of requestIds) {
      try {
        await this.reviewRequest(tenant, id, { decision: 'approved' }, actor);
        approvedIds.push(id);
      } catch (err) {
        failed.push({
          id,
          message: err instanceof Error ? err.message : 'Approval failed',
        });
      }
    }

    return { approvedIds, failed };
  }

  async bulkImportStaff(
    tenant: TenantContext,
    input: BulkStaffImportInput,
    actor: RoleGiver,
  ): Promise<BulkStaffImportResult> {
    const created: BulkStaffImportResult['created'] = [];
    const errors: BulkStaffImportResult['errors'] = [];

    for (let i = 0; i < input.rows.length; i++) {
      const row = input.rows[i]!;
      const rowNumber = i + 1;
      try {
        const res = await this.schoolMasterService.createStaff(tenant, row, actor);
        created.push({
          rowNumber,
          employeeCode: res.staff.employeeCode,
          fullName: res.staff.fullName,
          email: res.staff.email,
          temporaryPassword: res.credential?.temporaryPassword,
        });
      } catch (err) {
        errors.push({
          rowNumber,
          identifier: row.email || row.employeeCode,
          message: err instanceof Error ? err.message : 'Failed to import staff row',
        });
      }
    }

    return {
      total: input.rows.length,
      createdCount: created.length,
      failedCount: errors.length,
      created,
      errors,
    };
  }

  async bulkImportStudents(
    tenant: TenantContext,
    input: BulkStudentsImportInput,
  ): Promise<BulkStudentsImportResult> {
    // Pre-fetch classes once so CSV rows can specify human-readable `className` (e.g. "10-A")
    const allClasses = await this.schoolMasterService.listClasses(tenant);
    const classIdByKey = new Map<string, string>();
    for (const c of allClasses) {
      classIdByKey.set(normalizeClassKey(`${c.gradeName}-${c.section}`), c.id);
      classIdByKey.set(normalizeClassKey(`${c.gradeName}${c.section}`), c.id);
    }

    const created: BulkStudentsImportResult['created'] = [];
    const errors: BulkStudentsImportResult['errors'] = [];

    for (let i = 0; i < input.rows.length; i++) {
      const row = input.rows[i]!;
      const rowNumber = i + 1;
      try {
        let resolvedClassId = row.classId ?? null;
        if (!resolvedClassId && row.className) {
          resolvedClassId = classIdByKey.get(normalizeClassKey(row.className)) ?? null;
        }
        const { className: _unused, ...studentInput } = row;
        const res = await this.schoolMasterService.createStudent(tenant, {
          ...studentInput,
          classId: resolvedClassId,
        });
        created.push({
          rowNumber,
          admissionNumber: res.student.admissionNumber,
          fullName: res.student.fullName,
          credentials: res.credentials,
        });
      } catch (err) {
        errors.push({
          rowNumber,
          identifier: row.admissionNumber || row.fullName,
          message: err instanceof Error ? err.message : 'Failed to import student row',
        });
      }
    }

    return {
      total: input.rows.length,
      createdCount: created.length,
      failedCount: errors.length,
      created,
      errors,
    };
  }

  // --- Helpers ---

  private assertInviteUsable(invite: typeof onboardingInvites.$inferSelect): void {
    if (!invite.isActive) {
      throw new BadRequestError('This invite link has been revoked by the school');
    }
    if (invite.expiresAt && invite.expiresAt.getTime() < Date.now()) {
      throw new BadRequestError('This invite link has expired');
    }
    if (invite.maxUses !== null && invite.usedCount >= invite.maxUses) {
      throw new BadRequestError('This invite link has reached its maximum registrations limit');
    }
  }

  private async createPrehashedAuthUser(params: {
    tenantId: string;
    name: string;
    email: string;
    role: Role;
    secondaryRoles: Role[];
    passwordHash: string | null;
  }): Promise<string> {
    if (!params.passwordHash) {
      throw new BadRequestError('Missing password hash for onboarding request');
    }
    const saasDb = this.saasDbProvider();
    const existing = await saasDb
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(authUsers.email, params.email))
      .limit(1);

    if (existing[0]) {
      throw new ConflictError(`An account with email '${params.email}' already exists`);
    }

    const userId = crypto.randomUUID();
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
        password: params.passwordHash!,
      });
    });

    return userId;
  }

  private async createOrReusePrehashedParent(params: {
    tenantId: string;
    name: string;
    email: string;
    passwordHash: string | null;
  }): Promise<{ userId: string; created: boolean }> {
    const saasDb = this.saasDbProvider();
    const existing = await saasDb
      .select({ id: authUsers.id, tenantId: authUsers.tenantId, role: authUsers.role })
      .from(authUsers)
      .where(eq(authUsers.email, params.email))
      .limit(1);

    if (existing[0]) {
      if (existing[0].tenantId === params.tenantId && existing[0].role === 'PARENT') {
        return { userId: existing[0].id, created: false };
      }
      throw new ConflictError(`An account with email '${params.email}' already exists`);
    }

    const userId = await this.createPrehashedAuthUser({
      tenantId: params.tenantId,
      name: params.name,
      email: params.email,
      role: 'PARENT',
      secondaryRoles: [],
      passwordHash: params.passwordHash,
    });
    return { userId, created: true };
  }

  private serializeInvite(
    row: typeof onboardingInvites.$inferSelect,
    className: string | null,
  ): SerializedInvite {
    return {
      id: row.id,
      code: row.code,
      targetType: row.targetType as 'staff' | 'student',
      label: row.label,
      classId: row.classId,
      className,
      defaultRole: row.defaultRole,
      maxUses: row.maxUses,
      usedCount: row.usedCount,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private serializeRequest(
    row: typeof onboardingRequests.$inferSelect,
    className: string | null,
  ): SerializedOnboardingRequest {
    return {
      id: row.id,
      inviteId: row.inviteId,
      targetType: row.targetType as 'staff' | 'student',
      classId: row.classId,
      className,
      status: row.status as 'pending' | 'approved' | 'rejected',
      applicantName: row.applicantName,
      applicantEmail: row.applicantEmail,
      payload: row.payload,
      rejectionReason: row.rejectionReason,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
