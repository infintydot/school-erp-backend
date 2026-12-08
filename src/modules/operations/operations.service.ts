import crypto from 'node:crypto';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { Role } from '../../auth/roles.js';
import {
  busGpsPings,
  busRoutes,
  inventoryItems,
  payrollRuns,
  schoolExpenses,
  staffLeaveRequests,
  staffProfiles,
  studentBusAssignments,
  students,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type {
  AdjustInventoryInput,
  AssignStudentBusInput,
  CreateBusRouteInput,
  CreateExpenseInput,
  CreateInventoryItemInput,
  CreateLeaveRequestInput,
  GeneratePayrollInput,
  IngestBusGpsInput,
  ReviewLeaveInput,
} from './operations.schemas.js';

export interface LiveBusLocationView {
  route: {
    id: string;
    routeCode: string;
    routeName: string;
    vehicleNumber: string;
    driverName: string;
    driverPhone: string;
    stops: Array<{ name: string; seq: number; lat: number; lng: number; etaMinutes: number }>;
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

export interface OperationsService {
  // HR & Payroll
  createLeaveRequest(
    tenant: TenantContext,
    input: CreateLeaveRequestInput,
    actor?: { userId: string; effectiveRoles: readonly Role[] },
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
  generatePayroll(
    tenant: TenantContext,
    input: GeneratePayrollInput,
  ): Promise<typeof payrollRuns.$inferSelect>;
  listPayrollRuns(
    tenant: TenantContext,
    payMonth?: string,
  ): Promise<Array<typeof payrollRuns.$inferSelect>>;

  // Expenses & Inventory
  recordExpense(
    tenant: TenantContext,
    input: CreateExpenseInput,
    actorUserId: string,
  ): Promise<typeof schoolExpenses.$inferSelect>;
  listExpenses(
    tenant: TenantContext,
    category?: string,
  ): Promise<{ totalMinorUnits: number; items: Array<typeof schoolExpenses.$inferSelect> }>;
  createInventoryItem(
    tenant: TenantContext,
    input: CreateInventoryItemInput,
  ): Promise<typeof inventoryItems.$inferSelect>;
  listInventory(tenant: TenantContext): Promise<
    Array<(typeof inventoryItems.$inferSelect) & { isLowStock: boolean }>
  >;
  adjustInventory(
    tenant: TenantContext,
    itemId: string,
    input: AdjustInventoryInput,
  ): Promise<typeof inventoryItems.$inferSelect>;

  // Transport & Live Bus Tracking
  createBusRoute(
    tenant: TenantContext,
    input: CreateBusRouteInput,
  ): Promise<typeof busRoutes.$inferSelect>;
  listBusRoutes(tenant: TenantContext): Promise<Array<typeof busRoutes.$inferSelect>>;
  assignStudentBus(
    tenant: TenantContext,
    input: AssignStudentBusInput,
  ): Promise<typeof studentBusAssignments.$inferSelect>;
  ingestBusGps(
    tenant: TenantContext,
    routeId: string,
    input: IngestBusGpsInput,
  ): Promise<typeof busGpsPings.$inferSelect>;
  getRouteLiveLocation(tenant: TenantContext, routeId: string): Promise<LiveBusLocationView>;
  getParentChildLiveBus(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<LiveBusLocationView>;
}

export function calculatePayrollDeductions(input: {
  workingDays: number;
  lopDays: number;
  grossMinorUnits: number;
  pfPercentage: number;
  otherDeductionsMinorUnits: number;
}): {
  lopDeductionMinorUnits: number;
  pfDeductionMinorUnits: number;
  netMinorUnits: number;
} {
  if (input.lopDays > input.workingDays) {
    throw new BadRequestError('lopDays cannot exceed workingDays');
  }
  const lopDeductionMinorUnits = Math.round(
    (input.grossMinorUnits / input.workingDays) * input.lopDays,
  );
  const pfDeductionMinorUnits = Math.round((input.grossMinorUnits * input.pfPercentage) / 100);
  const totalDeductions =
    lopDeductionMinorUnits + pfDeductionMinorUnits + input.otherDeductionsMinorUnits;
  const netMinorUnits = Math.max(0, input.grossMinorUnits - totalDeductions);

  return { lopDeductionMinorUnits, pfDeductionMinorUnits, netMinorUnits };
}

function generatePayslipNumber(payMonth: string): string {
  const ym = payMonth.replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${ym}-${rand}`;
}

export class PgOperationsService implements OperationsService {
  // --- Staff HR & Payroll ---

  async createLeaveRequest(
    tenant: TenantContext,
    input: CreateLeaveRequestInput,
    actor?: { userId: string; effectiveRoles: readonly Role[] },
  ) {
    if (input.endDate < input.startDate) {
      throw new BadRequestError('endDate cannot be before startDate');
    }
    return withTenantDb(tenant.schemaName, async (db) => {
      if (actor && !actor.effectiveRoles.includes('SCHOOL_ADMIN')) {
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
        .limit(100),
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

  async generatePayroll(tenant: TenantContext, input: GeneratePayrollInput) {
    const calc = calculatePayrollDeductions({
      workingDays: input.workingDays,
      lopDays: input.lopDays,
      grossMinorUnits: input.grossMinorUnits,
      pfPercentage: input.pfPercentage,
      otherDeductionsMinorUnits: input.otherDeductionsMinorUnits,
    });

    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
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
            otherDeductionsMinorUnits: input.otherDeductionsMinorUnits,
            netMinorUnits: calc.netMinorUnits,
            status: input.markAsPaid ? 'paid' : 'finalized',
            payslipNumber: generatePayslipNumber(input.payMonth),
            paidAt: input.markAsPaid ? now : null,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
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

  // --- Expenses & Inventory ---

  async recordExpense(tenant: TenantContext, input: CreateExpenseInput, actorUserId: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(schoolExpenses)
        .values({
          category: input.category,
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

  async listExpenses(tenant: TenantContext, category?: string) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const items = await db
        .select()
        .from(schoolExpenses)
        .where(category ? eq(schoolExpenses.category, category) : undefined)
        .orderBy(desc(schoolExpenses.expenseDate))
        .limit(100);

      const totalMinorUnits = items.reduce((sum, item) => sum + item.amountMinorUnits, 0);
      return { totalMinorUnits, items };
    });
  }

  async createInventoryItem(tenant: TenantContext, input: CreateInventoryItemInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(inventoryItems)
          .values({
            sku: input.sku,
            name: input.name,
            category: input.category,
            quantityInStock: input.quantityInStock,
            reorderLevel: input.reorderLevel,
            unitCostMinorUnits: input.unitCostMinorUnits,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictError(`Inventory SKU '${input.sku}' already exists`);
      }
      throw err;
    }
  }

  async listInventory(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const rows = await db.select().from(inventoryItems).orderBy(asc(inventoryItems.name));
      return rows.map((row) => ({
        ...row,
        isLowStock: row.quantityInStock <= row.reorderLevel,
      }));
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

  // --- Transport & Live Bus Tracking ---

  async createBusRoute(tenant: TenantContext, input: CreateBusRouteInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(busRoutes)
          .values({
            routeCode: input.routeCode,
            routeName: input.routeName,
            vehicleNumber: input.vehicleNumber,
            driverName: input.driverName,
            driverPhone: input.driverPhone,
            stops: input.stops,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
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

  async ingestBusGps(tenant: TenantContext, routeId: string, input: IngestBusGpsInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [route] = await db
        .select({ id: busRoutes.id })
        .from(busRoutes)
        .where(eq(busRoutes.id, routeId))
        .limit(1);

      if (!route) throw new NotFoundError('Bus route not found');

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

  async getRouteLiveLocation(tenant: TenantContext, routeId: string): Promise<LiveBusLocationView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [route] = await db
        .select()
        .from(busRoutes)
        .where(eq(busRoutes.id, routeId))
        .limit(1);

      if (!route) throw new NotFoundError('Bus route not found');

      const [latest] = await db
        .select()
        .from(busGpsPings)
        .where(eq(busGpsPings.routeId, routeId))
        .orderBy(desc(busGpsPings.recordedAt))
        .limit(1);

      return {
        route: {
          id: route.id,
          routeCode: route.routeCode,
          routeName: route.routeName,
          vehicleNumber: route.vehicleNumber,
          driverName: route.driverName,
          driverPhone: route.driverPhone,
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
      const [child] = await db
        .select({ id: students.id, parentAuthUserId: students.parentAuthUserId })
        .from(students)
        .where(eq(students.id, studentId))
        .limit(1);

      if (!child) throw new NotFoundError('Student not found');
      if (child.parentAuthUserId !== parentAuthUserId) {
        throw new ForbiddenError('You can only track bus location for your own children');
      }

      const [assignment] = await db
        .select()
        .from(studentBusAssignments)
        .where(eq(studentBusAssignments.studentId, studentId))
        .limit(1);

      if (!assignment) {
        throw new NotFoundError('No school bus route assigned to this student');
      }

      const [route] = await db
        .select()
        .from(busRoutes)
        .where(eq(busRoutes.id, assignment.routeId))
        .limit(1);

      if (!route) throw new NotFoundError('Assigned bus route not found');

      const [latest] = await db
        .select()
        .from(busGpsPings)
        .where(eq(busGpsPings.routeId, route.id))
        .orderBy(desc(busGpsPings.recordedAt))
        .limit(1);

      return {
        route: {
          id: route.id,
          routeCode: route.routeCode,
          routeName: route.routeName,
          vehicleNumber: route.vehicleNumber,
          driverName: route.driverName,
          driverPhone: route.driverPhone,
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
