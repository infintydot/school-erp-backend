import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, gte, lte, sql } from 'drizzle-orm';
import { hasPermission, type DepartmentKey, type Role } from '../../auth/roles.js';
import {
  busGpsPings,
  busRoutes,
  customCategories,
  inventoryItems,
  payrollRuns,
  schoolExpenses,
  schoolHolidays,
  staffAttendance,
  staffLeaveRequests,
  staffProfiles,
  staffSalaryStructures,
  studentBusAssignments,
  students,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';
import type {
  AdjustInventoryInput,
  AssignStudentBusInput,
  CreateBusRouteInput,
  CreateExpenseInput,
  CreateHolidayInput,
  CreateInventoryItemInput,
  CreateLeaveRequestInput,
  GeneratePayrollInput,
  IngestBusGpsInput,
  RecordStaffAttendanceInput,
  ReviewLeaveInput,
  UpdateTripStatusInput,
  UpsertSalaryStructureInput,
} from './operations.schemas.js';

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Electricity',
  'Bus Fuel',
  'Maintenance & Repairs',
  'Supplies & Stationery',
  'Other',
] as const;

export const DEFAULT_INVENTORY_CATEGORIES = [
  'Uniform',
  'Book',
  'Library Asset',
  'Sports Asset',
  'Lab Equipment',
] as const;

export interface OperationsActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

export interface LiveBusLocationView {
  route: {
    id: string;
    routeCode: string;
    routeName: string;
    vehicleNumber: string;
    driverName: string;
    driverPhone: string;
    tripStatus?: string;
    stops: Array<{ name: string; seq: number; lat?: number; lng?: number; etaMinutes: number }>;
  };
  pickupStopName?: string;
  dropStopName?: string;
  latestPosition: {
    latitude: number;
    longitude: number;
    speedKmh: number;
    heading: number;
    recordedAt: string;
  } | null;
}

export interface MonthlyExpenseGroup {
  month: string; // YYYY-MM
  totalMinorUnits: number;
  count: number;
  byCategory: Array<{
    category: string;
    totalMinorUnits: number;
    count: number;
  }>;
}

export interface MonthlyInventoryGroup {
  month: string; // YYYY-MM
  totalValueMinorUnits: number;
  totalQuantity: number;
  count: number;
  byCategory: Array<{
    category: string;
    totalValueMinorUnits: number;
    totalQuantity: number;
    count: number;
  }>;
}

export interface StaffAttendanceRowView {
  id: string;
  staffId: string;
  staffName: string;
  employeeCode: string;
  designation: string;
  attendanceDate: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  workingHours: number | null;
  status: string;
  remarks: string | null;
}

export interface StaffLeaveBalanceView {
  staffId: string;
  staffName: string;
  employeeCode: string;
  casualUsed: number;
  casualQuota: number;
  sickUsed: number;
  sickQuota: number;
  earnedUsed: number;
  earnedQuota: number;
  lopDays: number;
}

export interface DriverRouteView {
  route: typeof busRoutes.$inferSelect;
  latestPosition: {
    latitude: number;
    longitude: number;
    speedKmh: number;
    heading: number;
    recordedAt: string;
  } | null;
  students: Array<{
    assignmentId: string;
    studentId: string;
    studentName: string;
    admissionNumber: string;
    parentName: string;
    parentPhone: string;
    pickupStopName: string;
    dropStopName: string;
  }>;
}

export interface OperationsService {
  // HR & Payroll
  createLeaveRequest(
    tenant: TenantContext,
    input: CreateLeaveRequestInput,
    actor?: OperationsActor,
  ): Promise<typeof staffLeaveRequests.$inferSelect>;
  listLeaveRequests(
    tenant: TenantContext,
    status?: string,
  ): Promise<Array<typeof staffLeaveRequests.$inferSelect>>;
  reviewLeaveRequest(
    tenant: TenantContext,
    leaveId: string,
    input: ReviewLeaveInput,
    reviewerUserId: string,
  ): Promise<typeof staffLeaveRequests.$inferSelect>;
  deleteLeaveRequest(
    tenant: TenantContext,
    leaveId: string,
    actor?: OperationsActor,
  ): Promise<{ deleted: true; id: string }>;
  getStaffLeaveBalances(tenant: TenantContext, year?: number): Promise<StaffLeaveBalanceView[]>;
  listMyLeaveRequests(
    tenant: TenantContext,
    authUserId: string,
  ): Promise<Array<typeof staffLeaveRequests.$inferSelect>>;
  getMyLeaveBalance(
    tenant: TenantContext,
    authUserId: string,
    year?: number,
  ): Promise<StaffLeaveBalanceView | null>;

  // Staff In & Out Attendance
  recordStaffAttendance(
    tenant: TenantContext,
    input: RecordStaffAttendanceInput,
    actor: OperationsActor,
  ): Promise<typeof staffAttendance.$inferSelect>;
  listStaffAttendance(
    tenant: TenantContext,
    filters?: { date?: string; month?: string; staffId?: string },
  ): Promise<StaffAttendanceRowView[]>;
  deleteStaffAttendance(
    tenant: TenantContext,
    attendanceId: string,
  ): Promise<{ deleted: true; id: string }>;

  // Salary Structures & Holidays
  listSalaryStructures(tenant: TenantContext): Promise<Array<typeof staffSalaryStructures.$inferSelect>>;
  upsertSalaryStructure(
    tenant: TenantContext,
    staffId: string,
    input: UpsertSalaryStructureInput,
  ): Promise<typeof staffSalaryStructures.$inferSelect>;
  listHolidays(tenant: TenantContext): Promise<Array<typeof schoolHolidays.$inferSelect>>;
  createHoliday(
    tenant: TenantContext,
    input: CreateHolidayInput,
  ): Promise<typeof schoolHolidays.$inferSelect>;
  deleteHoliday(tenant: TenantContext, holidayId: string): Promise<{ deleted: true; id: string }>;

  // Payroll Runs
  generatePayroll(
    tenant: TenantContext,
    input: GeneratePayrollInput,
  ): Promise<typeof payrollRuns.$inferSelect>;
  listPayrollRuns(
    tenant: TenantContext,
    payMonth?: string,
  ): Promise<Array<typeof payrollRuns.$inferSelect>>;
  markPayrollPaid(
    tenant: TenantContext,
    payrollId: string,
  ): Promise<typeof payrollRuns.$inferSelect>;
  deletePayrollRun(tenant: TenantContext, payrollId: string): Promise<{ deleted: true; id: string }>;

  // Expenses & Inventory + Dynamic Categories
  listCategories(tenant: TenantContext, domain: 'expense' | 'inventory'): Promise<string[]>;
  createCategory(
    tenant: TenantContext,
    domain: 'expense' | 'inventory',
    name: string,
  ): Promise<{ domain: string; name: string }>;
  recordExpense(
    tenant: TenantContext,
    input: CreateExpenseInput,
    actorUserId: string,
  ): Promise<typeof schoolExpenses.$inferSelect>;
  listExpenses(
    tenant: TenantContext,
    category?: string,
    month?: string,
  ): Promise<{
    totalMinorUnits: number;
    items: Array<typeof schoolExpenses.$inferSelect>;
    categories?: string[];
    monthlySummary?: MonthlyExpenseGroup[];
  }>;
  deleteExpense(tenant: TenantContext, expenseId: string): Promise<{ deleted: true; id: string }>;

  createInventoryItem(
    tenant: TenantContext,
    input: CreateInventoryItemInput,
  ): Promise<typeof inventoryItems.$inferSelect>;
  listInventory(
    tenant: TenantContext,
    filters?: { category?: string; month?: string },
  ): Promise<Array<(typeof inventoryItems.$inferSelect) & { isLowStock: boolean }>>;
  getInventoryMonthlySummary(
    tenant: TenantContext,
    filters?: { category?: string; month?: string },
  ): Promise<{
    items: Array<(typeof inventoryItems.$inferSelect) & { isLowStock: boolean }>;
    categories: string[];
    monthlySummary: MonthlyInventoryGroup[];
  }>;
  adjustInventory(
    tenant: TenantContext,
    itemId: string,
    input: AdjustInventoryInput,
  ): Promise<typeof inventoryItems.$inferSelect>;
  deleteInventoryItem(tenant: TenantContext, itemId: string): Promise<{ deleted: true; id: string }>;

  // Transport & Live Bus Tracking + Van Drivers
  createBusRoute(
    tenant: TenantContext,
    input: CreateBusRouteInput,
  ): Promise<typeof busRoutes.$inferSelect>;
  listBusRoutes(tenant: TenantContext): Promise<Array<typeof busRoutes.$inferSelect>>;
  deleteBusRoute(tenant: TenantContext, routeId: string): Promise<{ deleted: true; id: string }>;
  assignStudentBus(
    tenant: TenantContext,
    input: AssignStudentBusInput,
  ): Promise<typeof studentBusAssignments.$inferSelect>;
  listStudentBusAssignments(
    tenant: TenantContext,
    routeId?: string,
  ): Promise<
    Array<{
      id: string;
      studentId: string;
      studentName: string;
      admissionNumber: string;
      parentName: string;
      parentPhone: string;
      routeId: string;
      routeCode: string;
      routeName: string;
      pickupStopName: string;
      dropStopName: string;
    }>
  >;
  deleteStudentBusAssignment(
    tenant: TenantContext,
    assignmentId: string,
  ): Promise<{ deleted: true; id: string }>;
  ingestBusGps(
    tenant: TenantContext,
    routeId: string,
    input: IngestBusGpsInput,
    actor?: OperationsActor,
  ): Promise<typeof busGpsPings.$inferSelect>;
  updateTripStatus(
    tenant: TenantContext,
    routeId: string,
    input: UpdateTripStatusInput,
    actor?: OperationsActor,
  ): Promise<typeof busRoutes.$inferSelect>;
  getDriverRoutes(tenant: TenantContext, driverAuthUserId: string): Promise<DriverRouteView[]>;
  getRouteLiveLocation(tenant: TenantContext, routeId: string): Promise<LiveBusLocationView>;
  getParentChildLiveBus(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<LiveBusLocationView>;
}

/**
 * `esiPercentage` and `taxMinorUnits` come from the saved salary structure (0 when there is none).
 * The requested `otherDeductionsMinorUnits` is the full total of non-LOP, non-PF deductions, ESI and tax
 * included. The larger of the two is used, so ESI and tax are never skipped and never deducted twice.
 */
export function calculatePayrollDeductions(input: {
  workingDays: number;
  lopDays: number;
  grossMinorUnits: number;
  pfPercentage: number;
  esiPercentage: number;
  taxMinorUnits: number;
  otherDeductionsMinorUnits: number;
}): {
  lopDeductionMinorUnits: number;
  pfDeductionMinorUnits: number;
  otherDeductionsMinorUnits: number;
  netMinorUnits: number;
} {
  if (input.lopDays > input.workingDays) {
    throw new BadRequestError('lopDays cannot exceed workingDays');
  }
  const lopDeductionMinorUnits = Math.round(
    (input.grossMinorUnits / input.workingDays) * input.lopDays,
  );
  const pfDeductionMinorUnits = Math.round((input.grossMinorUnits * input.pfPercentage) / 100);
  const esiDeductionMinorUnits = Math.round((input.grossMinorUnits * input.esiPercentage) / 100);
  const otherDeductionsMinorUnits = Math.max(
    input.otherDeductionsMinorUnits,
    esiDeductionMinorUnits + input.taxMinorUnits,
  );
  const totalDeductions = lopDeductionMinorUnits + pfDeductionMinorUnits + otherDeductionsMinorUnits;
  const netMinorUnits = Math.max(0, input.grossMinorUnits - totalDeductions);

  return { lopDeductionMinorUnits, pfDeductionMinorUnits, otherDeductionsMinorUnits, netMinorUnits };
}

export function computeWorkingHours(
  checkInTime: string | null | undefined,
  checkOutTime: string | null | undefined,
): number | null {
  if (!checkInTime || !checkOutTime) return null;
  const [inH, inM] = checkInTime.split(':').map(Number);
  const [outH, outM] = checkOutTime.split(':').map(Number);
  if (
    !Number.isFinite(inH) ||
    !Number.isFinite(inM) ||
    !Number.isFinite(outH) ||
    !Number.isFinite(outM)
  ) {
    return null;
  }
  const diffMins = outH! * 60 + outM! - (inH! * 60 + inM!);
  if (diffMins <= 0) return 0;
  return Math.round((diffMins / 60) * 100) / 100;
}

function generatePayslipNumber(payMonth: string): string {
  const ym = payMonth.replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${ym}-${rand}`;
}

function normalizeCategoryName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Other';
  return trimmed;
}

function mergeCategoryNames(defaults: readonly string[], extras: string[]): string[] {
  const seen = new Map<string, string>();
  for (const d of defaults) {
    seen.set(d.toLowerCase(), d);
  }
  for (const e of extras) {
    const clean = e.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, clean);
    }
  }
  return Array.from(seen.values());
}

export class PgOperationsService implements OperationsService {
  // --- Staff HR & Payroll ---

  async createLeaveRequest(
    tenant: TenantContext,
    input: CreateLeaveRequestInput,
    actor?: OperationsActor,
  ) {
    if (input.endDate < input.startDate) {
      throw new BadRequestError('endDate cannot be before startDate');
    }
    return withTenantDb(tenant.schemaName, async (db) => {
      const canManageAny =
        !actor ||
        hasPermission(
          actor.effectiveRoles,
          'school:hr:manage',
          actor.departmentPermissions ?? [],
        );

      if (actor && !canManageAny) {
        const [profile] = await db
          .select({ id: staffProfiles.id, authUserId: staffProfiles.authUserId })
          .from(staffProfiles)
          .where(eq(staffProfiles.id, input.staffId))
          .limit(1);

        if (!profile || profile.authUserId !== actor.userId) {
          throw new ForbiddenError('You can only submit leave requests for your own staff profile');
        }
      }

      const [created] = await db
        .insert(staffLeaveRequests)
        .values({
          staffId: input.staffId,
          leaveType: input.leaveType,
          startDate: input.startDate,
          endDate: input.endDate,
          daysCount: input.daysCount,
          reason: input.reason,
        })
        .returning();
      return created!;
    });
  }

  async listLeaveRequests(tenant: TenantContext, status?: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(staffLeaveRequests)
        .where(status ? eq(staffLeaveRequests.status, status) : undefined)
        .orderBy(desc(staffLeaveRequests.createdAt))
        .limit(200),
    );
  }

  async reviewLeaveRequest(
    tenant: TenantContext,
    leaveId: string,
    input: ReviewLeaveInput,
    reviewerUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [updated] = await db
        .update(staffLeaveRequests)
        .set({
          status: input.status,
          reviewedByUserId: reviewerUserId,
          reviewedAt: new Date(),
        })
        .where(eq(staffLeaveRequests.id, leaveId))
        .returning();
      if (!updated) throw new NotFoundError('Leave request not found');
      return updated;
    });
  }

  async deleteLeaveRequest(tenant: TenantContext, leaveId: string, actor?: OperationsActor) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select()
        .from(staffLeaveRequests)
        .where(eq(staffLeaveRequests.id, leaveId))
        .limit(1);
      if (!existing) throw new NotFoundError('Leave request not found');

      if (actor) {
        const canManageHr = hasPermission(
          actor.effectiveRoles,
          'school:hr:manage',
          actor.departmentPermissions ?? [],
        );
        if (!canManageHr) {
          const [staff] = await db
            .select({ authUserId: staffProfiles.authUserId })
            .from(staffProfiles)
            .where(eq(staffProfiles.id, existing.staffId))
            .limit(1);
          if (!staff || staff.authUserId !== actor.userId || existing.status !== 'pending') {
            throw new ForbiddenError('You can only delete your own pending leave requests');
          }
        }
      }

      await db.delete(staffLeaveRequests).where(eq(staffLeaveRequests.id, leaveId));
      return { deleted: true as const, id: leaveId };
    });
  }

  async getStaffLeaveBalances(tenant: TenantContext, year = new Date().getFullYear()) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const yearStart = `${year}-01-01`;
      const yearEnd = `${year}-12-31`;
      const [allStaff, approvedLeaves] = await Promise.all([
        db.select().from(staffProfiles).orderBy(asc(staffProfiles.fullName)),
        db
          .select()
          .from(staffLeaveRequests)
          .where(
            and(
              eq(staffLeaveRequests.status, 'approved'),
              gte(staffLeaveRequests.startDate, yearStart),
              lte(staffLeaveRequests.startDate, yearEnd),
            ),
          ),
      ]);

      const usage = new Map<
        string,
        { casual: number; sick: number; earned: number; lop: number }
      >();
      for (const l of approvedLeaves) {
        const cur = usage.get(l.staffId) ?? { casual: 0, sick: 0, earned: 0, lop: 0 };
        if (l.leaveType === 'casual') cur.casual += l.daysCount;
        else if (l.leaveType === 'sick') cur.sick += l.daysCount;
        else if (l.leaveType === 'earned') cur.earned += l.daysCount;
        else if (l.leaveType === 'lop') cur.lop += l.daysCount;
        usage.set(l.staffId, cur);
      }

      return allStaff.map((s) => {
        const u = usage.get(s.id) ?? { casual: 0, sick: 0, earned: 0, lop: 0 };
        return {
          staffId: s.id,
          staffName: s.fullName,
          employeeCode: s.employeeCode,
          casualUsed: u.casual,
          casualQuota: 12,
          sickUsed: u.sick,
          sickQuota: 10,
          earnedUsed: u.earned,
          earnedQuota: 15,
          lopDays: u.lop,
        };
      });
    });
  }

  async listMyLeaveRequests(tenant: TenantContext, authUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [profile] = await db
        .select({ id: staffProfiles.id })
        .from(staffProfiles)
        .where(eq(staffProfiles.authUserId, authUserId))
        .limit(1);
      if (!profile) return [];
      return db
        .select()
        .from(staffLeaveRequests)
        .where(eq(staffLeaveRequests.staffId, profile.id))
        .orderBy(desc(staffLeaveRequests.createdAt))
        .limit(100);
    });
  }

  async getMyLeaveBalance(
    tenant: TenantContext,
    authUserId: string,
    year = new Date().getFullYear(),
  ): Promise<StaffLeaveBalanceView | null> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [profile] = await db
        .select()
        .from(staffProfiles)
        .where(eq(staffProfiles.authUserId, authUserId))
        .limit(1);
      if (!profile) return null;

      const yearStart = `${year}-01-01`;
      const yearEnd = `${year}-12-31`;
      const approvedLeaves = await db
        .select()
        .from(staffLeaveRequests)
        .where(
          and(
            eq(staffLeaveRequests.staffId, profile.id),
            eq(staffLeaveRequests.status, 'approved'),
            gte(staffLeaveRequests.startDate, yearStart),
            lte(staffLeaveRequests.startDate, yearEnd),
          ),
        );

      const u = { casual: 0, sick: 0, earned: 0, lop: 0 };
      for (const l of approvedLeaves) {
        if (l.leaveType === 'casual') u.casual += l.daysCount;
        else if (l.leaveType === 'sick') u.sick += l.daysCount;
        else if (l.leaveType === 'earned') u.earned += l.daysCount;
        else if (l.leaveType === 'lop') u.lop += l.daysCount;
      }

      return {
        staffId: profile.id,
        staffName: profile.fullName,
        employeeCode: profile.employeeCode,
        casualUsed: u.casual,
        casualQuota: 12,
        sickUsed: u.sick,
        sickQuota: 10,
        earnedUsed: u.earned,
        earnedQuota: 15,
        lopDays: u.lop,
      };
    });
  }

  // --- Staff In & Out Attendance ---

  async recordStaffAttendance(
    tenant: TenantContext,
    input: RecordStaffAttendanceInput,
    actor: OperationsActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const canManageHr = hasPermission(
        actor.effectiveRoles,
        'school:hr:manage',
        actor.departmentPermissions ?? [],
      );

      if (!canManageHr) {
        const [profile] = await db
          .select({ id: staffProfiles.id, authUserId: staffProfiles.authUserId })
          .from(staffProfiles)
          .where(eq(staffProfiles.id, input.staffId))
          .limit(1);
        if (!profile || profile.authUserId !== actor.userId) {
          throw new ForbiddenError('You can only record your own check-in / check-out');
        }
      }

      const [existing] = await db
        .select()
        .from(staffAttendance)
        .where(
          and(
            eq(staffAttendance.staffId, input.staffId),
            eq(staffAttendance.attendanceDate, input.attendanceDate),
          ),
        )
        .limit(1);

      const finalCheckIn =
        input.checkInTime !== undefined ? input.checkInTime : (existing?.checkInTime ?? null);
      const finalCheckOut =
        input.checkOutTime !== undefined ? input.checkOutTime : (existing?.checkOutTime ?? null);
      const workingHours = computeWorkingHours(finalCheckIn, finalCheckOut);
      const now = new Date();

      const [saved] = await db
        .insert(staffAttendance)
        .values({
          staffId: input.staffId,
          attendanceDate: input.attendanceDate,
          checkInTime: finalCheckIn,
          checkOutTime: finalCheckOut,
          workingHours,
          status: input.status,
          remarks: input.remarks ?? existing?.remarks ?? null,
          markedByUserId: actor.userId,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [staffAttendance.staffId, staffAttendance.attendanceDate],
          set: {
            checkInTime: finalCheckIn,
            checkOutTime: finalCheckOut,
            workingHours,
            status: input.status,
            remarks: input.remarks ?? existing?.remarks ?? null,
            markedByUserId: actor.userId,
            updatedAt: now,
          },
        })
        .returning();

      return saved!;
    });
  }

  async listStaffAttendance(
    tenant: TenantContext,
    filters?: { date?: string; month?: string; staffId?: string },
  ): Promise<StaffAttendanceRowView[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (filters?.date) {
        conditions.push(eq(staffAttendance.attendanceDate, filters.date));
      } else if (filters?.month && /^\d{4}-\d{2}$/.test(filters.month)) {
        conditions.push(gte(staffAttendance.attendanceDate, `${filters.month}-01`));
        conditions.push(lte(staffAttendance.attendanceDate, `${filters.month}-31`));
      }
      if (filters?.staffId) {
        conditions.push(eq(staffAttendance.staffId, filters.staffId));
      }

      const rows = await db
        .select({
          id: staffAttendance.id,
          staffId: staffAttendance.staffId,
          staffName: staffProfiles.fullName,
          employeeCode: staffProfiles.employeeCode,
          designation: staffProfiles.designation,
          attendanceDate: staffAttendance.attendanceDate,
          checkInTime: staffAttendance.checkInTime,
          checkOutTime: staffAttendance.checkOutTime,
          workingHours: staffAttendance.workingHours,
          status: staffAttendance.status,
          remarks: staffAttendance.remarks,
        })
        .from(staffAttendance)
        .innerJoin(staffProfiles, eq(staffAttendance.staffId, staffProfiles.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(staffAttendance.attendanceDate), asc(staffProfiles.fullName))
        .limit(500);

      return rows;
    });
  }

  async deleteStaffAttendance(tenant: TenantContext, attendanceId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(staffAttendance)
        .where(eq(staffAttendance.id, attendanceId))
        .returning({ id: staffAttendance.id });
      if (!deleted) throw new NotFoundError('Staff attendance record not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  // --- Salary Structures & Holidays ---

  async listSalaryStructures(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(staffSalaryStructures).orderBy(desc(staffSalaryStructures.updatedAt)),
    );
  }

  async upsertSalaryStructure(
    tenant: TenantContext,
    staffId: string,
    input: UpsertSalaryStructureInput,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const now = new Date();
      const [saved] = await db
        .insert(staffSalaryStructures)
        .values({
          staffId,
          basicMinorUnits: input.basicMinorUnits,
          hraMinorUnits: input.hraMinorUnits,
          allowancesMinorUnits: input.allowancesMinorUnits,
          pfPercentage: input.pfPercentage,
          esiPercentage: input.esiPercentage,
          taxMinorUnits: input.taxMinorUnits,
          bankAccountNumber: input.bankAccountNumber ?? null,
          bankIfsc: input.bankIfsc ?? null,
          panNumber: input.panNumber ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [staffSalaryStructures.staffId],
          set: {
            basicMinorUnits: input.basicMinorUnits,
            hraMinorUnits: input.hraMinorUnits,
            allowancesMinorUnits: input.allowancesMinorUnits,
            pfPercentage: input.pfPercentage,
            esiPercentage: input.esiPercentage,
            taxMinorUnits: input.taxMinorUnits,
            bankAccountNumber: input.bankAccountNumber ?? null,
            bankIfsc: input.bankIfsc ?? null,
            panNumber: input.panNumber ?? null,
            updatedAt: now,
          },
        })
        .returning();
      return saved!;
    });
  }

  async listHolidays(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(schoolHolidays).orderBy(asc(schoolHolidays.holidayDate)),
    );
  }

  async createHoliday(tenant: TenantContext, input: CreateHolidayInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(schoolHolidays)
        .values({
          name: input.name,
          holidayDate: input.holidayDate,
          holidayType: input.holidayType,
          description: input.description ?? null,
        })
        .returning();
      return created!;
    });
  }

  async deleteHoliday(tenant: TenantContext, holidayId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(schoolHolidays)
        .where(eq(schoolHolidays.id, holidayId))
        .returning({ id: schoolHolidays.id });
      if (!deleted) throw new NotFoundError('Holiday not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  // --- Payroll Runs ---

  async generatePayroll(tenant: TenantContext, input: GeneratePayrollInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [structure] = await db
          .select({
            esiPercentage: staffSalaryStructures.esiPercentage,
            taxMinorUnits: staffSalaryStructures.taxMinorUnits,
          })
          .from(staffSalaryStructures)
          .where(eq(staffSalaryStructures.staffId, input.staffId))
          .limit(1);
        const calc = calculatePayrollDeductions({
          workingDays: input.workingDays,
          lopDays: input.lopDays,
          grossMinorUnits: input.grossMinorUnits,
          pfPercentage: input.pfPercentage,
          esiPercentage: structure?.esiPercentage ?? 0,
          taxMinorUnits: structure?.taxMinorUnits ?? 0,
          otherDeductionsMinorUnits: input.otherDeductionsMinorUnits,
        });

        const now = new Date();
        const [created] = await db
          .insert(payrollRuns)
          .values({
            staffId: input.staffId,
            payMonth: input.payMonth,
            workingDays: input.workingDays,
            lopDays: input.lopDays,
            grossMinorUnits: input.grossMinorUnits,
            lopDeductionMinorUnits: calc.lopDeductionMinorUnits,
            pfDeductionMinorUnits: calc.pfDeductionMinorUnits,
            otherDeductionsMinorUnits: calc.otherDeductionsMinorUnits,
            netMinorUnits: calc.netMinorUnits,
            status: input.markAsPaid ? 'paid' : 'finalized',
            payslipNumber: generatePayslipNumber(input.payMonth),
            paidAt: input.markAsPaid ? now : null,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ConflictError(`Payroll already generated for this staff member for ${input.payMonth}`);
      }
      throw err;
    }
  }

  async listPayrollRuns(tenant: TenantContext, payMonth?: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select()
        .from(payrollRuns)
        .where(payMonth ? eq(payrollRuns.payMonth, payMonth) : undefined)
        .orderBy(desc(payrollRuns.payMonth), desc(payrollRuns.createdAt))
        .limit(200),
    );
  }

  async markPayrollPaid(tenant: TenantContext, payrollId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [updated] = await db
        .update(payrollRuns)
        .set({ status: 'paid', paidAt: new Date() })
        .where(eq(payrollRuns.id, payrollId))
        .returning();
      if (!updated) throw new NotFoundError('Payroll run not found');
      return updated;
    });
  }

  async deletePayrollRun(tenant: TenantContext, payrollId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(payrollRuns)
        .where(eq(payrollRuns.id, payrollId))
        .returning({ id: payrollRuns.id });
      if (!deleted) throw new NotFoundError('Payroll run not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  // --- Dynamic Categories, Expenses & Inventory ---

  async listCategories(tenant: TenantContext, domain: 'expense' | 'inventory'): Promise<string[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [savedRows, usedRows] = await Promise.all([
        db
          .select({ name: customCategories.name })
          .from(customCategories)
          .where(eq(customCategories.domain, domain))
          .orderBy(asc(customCategories.name)),
        domain === 'expense'
          ? db.selectDistinct({ name: schoolExpenses.category }).from(schoolExpenses)
          : db.selectDistinct({ name: inventoryItems.category }).from(inventoryItems),
      ]);

      const defaults =
        domain === 'expense' ? DEFAULT_EXPENSE_CATEGORIES : DEFAULT_INVENTORY_CATEGORIES;
      return mergeCategoryNames(defaults, [
        ...savedRows.map((r) => r.name),
        ...usedRows.map((r) => r.name),
      ]);
    });
  }

  async createCategory(tenant: TenantContext, domain: 'expense' | 'inventory', name: string) {
    const clean = normalizeCategoryName(name);
    return withTenantDb(tenant.schemaName, async (db) => {
      await db
        .insert(customCategories)
        .values({ domain, name: clean })
        .onConflictDoNothing({
          target: [customCategories.domain, customCategories.name],
        });
      return { domain, name: clean };
    });
  }

  async recordExpense(tenant: TenantContext, input: CreateExpenseInput, actorUserId: string) {
    const categoryName = normalizeCategoryName(input.category);
    return withTenantDb(tenant.schemaName, async (db) => {
      // Auto-persist any custom category so it appears in the category dropdown next time
      await db
        .insert(customCategories)
        .values({ domain: 'expense', name: categoryName })
        .onConflictDoNothing({
          target: [customCategories.domain, customCategories.name],
        });

      const [created] = await db
        .insert(schoolExpenses)
        .values({
          category: categoryName,
          description: input.description,
          amountMinorUnits: input.amountMinorUnits,
          expenseDate: input.expenseDate,
          vendorName: input.vendorName ?? null,
          invoiceRef: input.invoiceRef ?? null,
          recordedByUserId: actorUserId,
        })
        .returning();
      return created!;
    });
  }

  async listExpenses(tenant: TenantContext, category?: string, month?: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (category) conditions.push(eq(schoolExpenses.category, category));
      if (month && /^\d{4}-\d{2}$/.test(month)) {
        conditions.push(gte(schoolExpenses.expenseDate, `${month}-01`));
        conditions.push(lte(schoolExpenses.expenseDate, `${month}-31`));
      }

      const [items, savedCats, usedCats] = await Promise.all([
        db
          .select()
          .from(schoolExpenses)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(schoolExpenses.expenseDate), desc(schoolExpenses.createdAt))
          .limit(500),
        db
          .select({ name: customCategories.name })
          .from(customCategories)
          .where(eq(customCategories.domain, 'expense')),
        db.selectDistinct({ name: schoolExpenses.category }).from(schoolExpenses),
      ]);

      const totalMinorUnits = items.reduce((sum, item) => sum + item.amountMinorUnits, 0);
      const categories = mergeCategoryNames(DEFAULT_EXPENSE_CATEGORIES, [
        ...savedCats.map((r) => r.name),
        ...usedCats.map((r) => r.name),
      ]);

      const monthMap = new Map<
        string,
        {
          totalMinorUnits: number;
          count: number;
          byCat: Map<string, { totalMinorUnits: number; count: number }>;
        }
      >();
      for (const item of items) {
        const ym = item.expenseDate.slice(0, 7);
        const entry = monthMap.get(ym) ?? {
          totalMinorUnits: 0,
          count: 0,
          byCat: new Map(),
        };
        entry.totalMinorUnits += item.amountMinorUnits;
        entry.count += 1;
        const catEntry = entry.byCat.get(item.category) ?? { totalMinorUnits: 0, count: 0 };
        catEntry.totalMinorUnits += item.amountMinorUnits;
        catEntry.count += 1;
        entry.byCat.set(item.category, catEntry);
        monthMap.set(ym, entry);
      }

      const monthlySummary: MonthlyExpenseGroup[] = Array.from(monthMap.entries())
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([ym, data]) => ({
          month: ym,
          totalMinorUnits: data.totalMinorUnits,
          count: data.count,
          byCategory: Array.from(data.byCat.entries())
            .sort(([, a], [, b]) => b.totalMinorUnits - a.totalMinorUnits)
            .map(([cat, stats]) => ({
              category: cat,
              totalMinorUnits: stats.totalMinorUnits,
              count: stats.count,
            })),
        }));

      return { totalMinorUnits, items, categories, monthlySummary };
    });
  }

  async deleteExpense(tenant: TenantContext, expenseId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(schoolExpenses)
        .where(eq(schoolExpenses.id, expenseId))
        .returning({ id: schoolExpenses.id });
      if (!deleted) throw new NotFoundError('Expense not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  async createInventoryItem(tenant: TenantContext, input: CreateInventoryItemInput) {
    const categoryName = normalizeCategoryName(input.category);
    const purchaseDate = input.purchaseDate ?? new Date().toISOString().slice(0, 10);
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        await db
          .insert(customCategories)
          .values({ domain: 'inventory', name: categoryName })
          .onConflictDoNothing({
            target: [customCategories.domain, customCategories.name],
          });

        const [created] = await db
          .insert(inventoryItems)
          .values({
            sku: input.sku,
            name: input.name,
            category: categoryName,
            quantityInStock: input.quantityInStock,
            reorderLevel: input.reorderLevel,
            unitCostMinorUnits: input.unitCostMinorUnits,
            purchaseDate,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ConflictError(`Inventory SKU '${input.sku}' already exists`);
      }
      throw err;
    }
  }

  async listInventory(
    tenant: TenantContext,
    filters?: { category?: string; month?: string },
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (filters?.category) conditions.push(eq(inventoryItems.category, filters.category));

      const rows = await db
        .select()
        .from(inventoryItems)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(inventoryItems.createdAt), asc(inventoryItems.name));

      const filtered = filters?.month
        ? rows.filter((r) => {
            const d = r.purchaseDate ?? r.createdAt.toISOString().slice(0, 10);
            return d.startsWith(filters.month!);
          })
        : rows;

      return filtered.map((row) => ({
        ...row,
        isLowStock: row.quantityInStock <= row.reorderLevel,
      }));
    });
  }

  async getInventoryMonthlySummary(
    tenant: TenantContext,
    filters?: { category?: string; month?: string },
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const conditions = [];
      if (filters?.category) conditions.push(eq(inventoryItems.category, filters.category));

      const [rows, savedCats, usedCats] = await Promise.all([
        db
          .select()
          .from(inventoryItems)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(inventoryItems.createdAt), asc(inventoryItems.name)),
        db
          .select({ name: customCategories.name })
          .from(customCategories)
          .where(eq(customCategories.domain, 'inventory')),
        db.selectDistinct({ name: inventoryItems.category }).from(inventoryItems),
      ]);

      const filtered = filters?.month
        ? rows.filter((r) => {
            const d = r.purchaseDate ?? r.createdAt.toISOString().slice(0, 10);
            return d.startsWith(filters.month!);
          })
        : rows;

      const items = filtered.map((row) => ({
        ...row,
        isLowStock: row.quantityInStock <= row.reorderLevel,
      }));

      const categories = mergeCategoryNames(DEFAULT_INVENTORY_CATEGORIES, [
        ...savedCats.map((r) => r.name),
        ...usedCats.map((r) => r.name),
      ]);

      const monthMap = new Map<
        string,
        {
          totalValueMinorUnits: number;
          totalQuantity: number;
          count: number;
          byCat: Map<string, { totalValueMinorUnits: number; totalQuantity: number; count: number }>;
        }
      >();
      for (const item of items) {
        const d = item.purchaseDate ?? item.createdAt.toISOString().slice(0, 10);
        const ym = d.slice(0, 7);
        const value = item.quantityInStock * item.unitCostMinorUnits;
        const entry = monthMap.get(ym) ?? {
          totalValueMinorUnits: 0,
          totalQuantity: 0,
          count: 0,
          byCat: new Map(),
        };
        entry.totalValueMinorUnits += value;
        entry.totalQuantity += item.quantityInStock;
        entry.count += 1;
        const catEntry = entry.byCat.get(item.category) ?? {
          totalValueMinorUnits: 0,
          totalQuantity: 0,
          count: 0,
        };
        catEntry.totalValueMinorUnits += value;
        catEntry.totalQuantity += item.quantityInStock;
        catEntry.count += 1;
        entry.byCat.set(item.category, catEntry);
        monthMap.set(ym, entry);
      }

      const monthlySummary: MonthlyInventoryGroup[] = Array.from(monthMap.entries())
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([ym, data]) => ({
          month: ym,
          totalValueMinorUnits: data.totalValueMinorUnits,
          totalQuantity: data.totalQuantity,
          count: data.count,
          byCategory: Array.from(data.byCat.entries())
            .sort(([, a], [, b]) => b.totalValueMinorUnits - a.totalValueMinorUnits)
            .map(([cat, stats]) => ({
              category: cat,
              totalValueMinorUnits: stats.totalValueMinorUnits,
              totalQuantity: stats.totalQuantity,
              count: stats.count,
            })),
        }));

      return { items, categories, monthlySummary };
    });
  }

  async adjustInventory(tenant: TenantContext, itemId: string, input: AdjustInventoryInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [item] = await db
        .select()
        .from(inventoryItems)
        .where(eq(inventoryItems.id, itemId))
        .limit(1);

      if (!item) throw new NotFoundError('Inventory item not found');
      const nextStock = item.quantityInStock + input.delta;
      if (nextStock < 0) {
        throw new BadRequestError(`Insufficient stock (current: ${item.quantityInStock})`);
      }

      const [updated] = await db
        .update(inventoryItems)
        .set({ quantityInStock: nextStock, updatedAt: new Date() })
        .where(eq(inventoryItems.id, itemId))
        .returning();
      return updated!;
    });
  }

  async deleteInventoryItem(tenant: TenantContext, itemId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(inventoryItems)
        .where(eq(inventoryItems.id, itemId))
        .returning({ id: inventoryItems.id });
      if (!deleted) throw new NotFoundError('Inventory item not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  // --- Transport & Live Bus Tracking + Van Drivers ---

  async createBusRoute(tenant: TenantContext, input: CreateBusRouteInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        let driverAuthUserId: string | null = null;
        if (input.driverStaffId) {
          const [driverStaff] = await db
            .select({ authUserId: staffProfiles.authUserId })
            .from(staffProfiles)
            .where(eq(staffProfiles.id, input.driverStaffId))
            .limit(1);
          driverAuthUserId = driverStaff?.authUserId ?? null;
        }

        const [created] = await db
          .insert(busRoutes)
          .values({
            routeCode: input.routeCode,
            routeName: input.routeName,
            vehicleNumber: input.vehicleNumber,
            driverName: input.driverName,
            driverPhone: input.driverPhone,
            driverStaffId: input.driverStaffId ?? null,
            driverAuthUserId,
            stops: input.stops,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ConflictError(`Bus route code '${input.routeCode}' already exists`);
      }
      throw err;
    }
  }

  async listBusRoutes(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(busRoutes).orderBy(asc(busRoutes.routeCode)),
    );
  }

  async deleteBusRoute(tenant: TenantContext, routeId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(busRoutes)
        .where(eq(busRoutes.id, routeId))
        .returning({ id: busRoutes.id });
      if (!deleted) throw new NotFoundError('Bus route not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  async assignStudentBus(tenant: TenantContext, input: AssignStudentBusInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [saved] = await db
        .insert(studentBusAssignments)
        .values({
          studentId: input.studentId,
          routeId: input.routeId,
          pickupStopName: input.pickupStopName,
          dropStopName: input.dropStopName,
        })
        .onConflictDoUpdate({
          target: [studentBusAssignments.studentId],
          set: {
            routeId: sql`excluded.route_id`,
            pickupStopName: sql`excluded.pickup_stop_name`,
            dropStopName: sql`excluded.drop_stop_name`,
          },
        })
        .returning();
      return saved!;
    });
  }

  async listStudentBusAssignments(tenant: TenantContext, routeId?: string) {
    return withTenantDb(tenant.schemaName, (db) =>
      db
        .select({
          id: studentBusAssignments.id,
          studentId: students.id,
          studentName: students.fullName,
          admissionNumber: students.admissionNumber,
          parentName: students.parentName,
          parentPhone: students.parentPhone,
          routeId: busRoutes.id,
          routeCode: busRoutes.routeCode,
          routeName: busRoutes.routeName,
          pickupStopName: studentBusAssignments.pickupStopName,
          dropStopName: studentBusAssignments.dropStopName,
        })
        .from(studentBusAssignments)
        .innerJoin(students, eq(studentBusAssignments.studentId, students.id))
        .innerJoin(busRoutes, eq(studentBusAssignments.routeId, busRoutes.id))
        .where(routeId ? eq(studentBusAssignments.routeId, routeId) : undefined)
        .orderBy(asc(busRoutes.routeCode), asc(students.fullName)),
    );
  }

  async deleteStudentBusAssignment(tenant: TenantContext, assignmentId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(studentBusAssignments)
        .where(eq(studentBusAssignments.id, assignmentId))
        .returning({ id: studentBusAssignments.id });
      if (!deleted) throw new NotFoundError('Bus assignment not found');
      return { deleted: true as const, id: deleted.id };
    });
  }

  async ingestBusGps(
    tenant: TenantContext,
    routeId: string,
    input: IngestBusGpsInput,
    actor?: OperationsActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [route] = await db
        .select({ id: busRoutes.id, driverAuthUserId: busRoutes.driverAuthUserId })
        .from(busRoutes)
        .where(eq(busRoutes.id, routeId))
        .limit(1);

      if (!route) throw new NotFoundError('Bus route not found');

      if (
        actor &&
        !hasPermission(
          actor.effectiveRoles,
          'school:transport:manage',
          actor.departmentPermissions ?? [],
        )
      ) {
        if (route.driverAuthUserId && route.driverAuthUserId !== actor.userId) {
          throw new ForbiddenError('Van Drivers can only update GPS for their assigned route');
        }
      }

      const [ping] = await db
        .insert(busGpsPings)
        .values({
          routeId,
          latitude: input.latitude,
          longitude: input.longitude,
          speedKmh: input.speedKmh,
          heading: input.heading,
        })
        .returning();
      return ping!;
    });
  }

  async updateTripStatus(
    tenant: TenantContext,
    routeId: string,
    input: UpdateTripStatusInput,
    actor?: OperationsActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [route] = await db
        .select()
        .from(busRoutes)
        .where(eq(busRoutes.id, routeId))
        .limit(1);

      if (!route) throw new NotFoundError('Bus route not found');

      if (
        actor &&
        !hasPermission(
          actor.effectiveRoles,
          'school:transport:manage',
          actor.departmentPermissions ?? [],
        )
      ) {
        if (route.driverAuthUserId && route.driverAuthUserId !== actor.userId) {
          throw new ForbiddenError('Van Drivers can only update trip status for their assigned route');
        }
      }

      const [updated] = await db
        .update(busRoutes)
        .set({ tripStatus: input.tripStatus })
        .where(eq(busRoutes.id, routeId))
        .returning();
      return updated!;
    });
  }

  async getDriverRoutes(
    tenant: TenantContext,
    driverAuthUserId: string,
  ): Promise<DriverRouteView[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [byLogin, byStaff] = await Promise.all([
        db
          .select()
          .from(busRoutes)
          .where(eq(busRoutes.driverAuthUserId, driverAuthUserId))
          .orderBy(asc(busRoutes.routeCode)),
        // Used when the route only knows the driver's staff record.
        db
          .select({ route: busRoutes })
          .from(busRoutes)
          .innerJoin(staffProfiles, eq(staffProfiles.id, busRoutes.driverStaffId))
          .where(eq(staffProfiles.authUserId, driverAuthUserId))
          .orderBy(asc(busRoutes.routeCode)),
      ]);
      const routes = byLogin.length > 0 ? byLogin : byStaff.map((row) => row.route);

      return Promise.all(
        routes.map(async (route): Promise<DriverRouteView> => {
          const [latestRows, assignedStudents] = await Promise.all([
            db
              .select()
              .from(busGpsPings)
              .where(eq(busGpsPings.routeId, route.id))
              .orderBy(desc(busGpsPings.recordedAt))
              .limit(1),
            db
              .select({
                assignmentId: studentBusAssignments.id,
                studentId: students.id,
                studentName: students.fullName,
                admissionNumber: students.admissionNumber,
                parentName: students.parentName,
                parentPhone: students.parentPhone,
                pickupStopName: studentBusAssignments.pickupStopName,
                dropStopName: studentBusAssignments.dropStopName,
              })
              .from(studentBusAssignments)
              .innerJoin(students, eq(studentBusAssignments.studentId, students.id))
              .where(eq(studentBusAssignments.routeId, route.id))
              .orderBy(asc(studentBusAssignments.pickupStopName), asc(students.fullName)),
          ]);

          const latest = latestRows[0];
          return {
            route,
            latestPosition: latest
              ? {
                  latitude: latest.latitude,
                  longitude: latest.longitude,
                  speedKmh: latest.speedKmh,
                  heading: latest.heading,
                  recordedAt: latest.recordedAt.toISOString(),
                }
              : null,
            students: assignedStudents,
          };
        }),
      );
    });
  }

  async getRouteLiveLocation(tenant: TenantContext, routeId: string): Promise<LiveBusLocationView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [[route], [latest]] = await Promise.all([
        db.select().from(busRoutes).where(eq(busRoutes.id, routeId)).limit(1),
        db
          .select()
          .from(busGpsPings)
          .where(eq(busGpsPings.routeId, routeId))
          .orderBy(desc(busGpsPings.recordedAt))
          .limit(1),
      ]);
      if (!route) throw new NotFoundError('Bus route not found');

      return {
        route: {
          id: route.id,
          routeCode: route.routeCode,
          routeName: route.routeName,
          vehicleNumber: route.vehicleNumber,
          driverName: route.driverName,
          driverPhone: route.driverPhone,
          tripStatus: route.tripStatus,
          stops: route.stops,
        },
        latestPosition: latest
          ? {
              latitude: latest.latitude,
              longitude: latest.longitude,
              speedKmh: latest.speedKmh,
              heading: latest.heading,
              recordedAt: latest.recordedAt.toISOString(),
            }
          : null,
      };
    });
  }

  async getParentChildLiveBus(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<LiveBusLocationView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const ridesOn = db
        .select({ routeId: studentBusAssignments.routeId })
        .from(studentBusAssignments)
        .where(eq(studentBusAssignments.studentId, studentId));
      const [[child], [ride], [latest]] = await Promise.all([
        db
          .select({ id: students.id, parentAuthUserId: students.parentAuthUserId })
          .from(students)
          .where(eq(students.id, studentId))
          .limit(1),
        db
          .select({ assignment: studentBusAssignments, route: busRoutes })
          .from(studentBusAssignments)
          .innerJoin(busRoutes, eq(busRoutes.id, studentBusAssignments.routeId))
          .where(eq(studentBusAssignments.studentId, studentId))
          .limit(1),
        db
          .select()
          .from(busGpsPings)
          .where(inArray(busGpsPings.routeId, ridesOn))
          .orderBy(desc(busGpsPings.recordedAt))
          .limit(1),
      ]);

      if (!child) throw new NotFoundError('Student not found');
      if (child.parentAuthUserId !== parentAuthUserId) {
        throw new ForbiddenError('You can only track bus location for your own children');
      }
      if (!ride) throw new NotFoundError('No school bus route assigned to this student');
      const { assignment, route } = ride;

      return {
        route: {
          id: route.id,
          routeCode: route.routeCode,
          routeName: route.routeName,
          vehicleNumber: route.vehicleNumber,
          driverName: route.driverName,
          driverPhone: route.driverPhone,
          tripStatus: route.tripStatus,
          stops: route.stops,
        },
        pickupStopName: assignment.pickupStopName,
        dropStopName: assignment.dropStopName,
        latestPosition: latest
          ? {
              latitude: latest.latitude,
              longitude: latest.longitude,
              speedKmh: latest.speedKmh,
              heading: latest.heading,
              recordedAt: latest.recordedAt.toISOString(),
            }
          : null,
      };
    });
  }
}
