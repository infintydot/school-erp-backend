import crypto from 'node:crypto';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Role } from '../../auth/roles.js';
import {
  feePayments,
  feeStructures,
  schoolSettings,
  studentFeeLedgers,
  students,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type {
  AssignFeeLedgerInput,
  CreateFeeStructureInput,
  InitiateOnlinePaymentInput,
  PaymentWebhookPayload,
  RecordOfflinePaymentInput,
} from './finance.schemas.js';

export interface RevenueOverview {
  totalBilledMinorUnits: number;
  totalCollectedMinorUnits: number;
  totalPendingMinorUnits: number;
  defaulterCount: number;
  currency: string;
}

export interface DefaulterItem {
  ledgerId: string;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  parentName: string;
  parentPhone: string;
  title: string;
  category: string;
  dueDate: string;
  amountDueMinorUnits: number;
  amountPaidMinorUnits: number;
  balanceMinorUnits: number;
  status: string;
}

export interface DigitalReceiptView {
  receiptNumber: string;
  schoolName: string;
  studentName: string;
  admissionNumber: string;
  feeTitle: string;
  category: string;
  amountPaidMinorUnits: number;
  paymentMethod: string;
  gatewayPaymentId: string | null;
  status: string;
  paidAt: string | null;
}

export interface ParentChildFeeSummary {
  totalYearDueMinorUnits: number;
  totalPaidMinorUnits: number;
  remainingBalanceMinorUnits: number;
  nextDue: {
    ledgerId: string;
    title: string;
    dueDate: string;
    balanceMinorUnits: number;
  } | null;
  ledgers: Array<typeof studentFeeLedgers.$inferSelect>;
  payments: Array<typeof feePayments.$inferSelect>;
}

export interface FinanceService {
  getRevenueOverview(tenant: TenantContext): Promise<RevenueOverview>;
  createFeeStructure(
    tenant: TenantContext,
    input: CreateFeeStructureInput,
  ): Promise<typeof feeStructures.$inferSelect>;
  listFeeStructures(tenant: TenantContext): Promise<Array<typeof feeStructures.$inferSelect>>;
  assignFeeLedgers(
    tenant: TenantContext,
    input: AssignFeeLedgerInput,
  ): Promise<{ assignedCount: number }>;
  listDefaulters(tenant: TenantContext): Promise<DefaulterItem[]>;
  recordOfflinePayment(
    tenant: TenantContext,
    input: RecordOfflinePaymentInput,
    actorUserId: string,
  ): Promise<typeof feePayments.$inferSelect>;

  // Parent Online Pay & Auto-Reconciliation
  getParentChildFees(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentChildFeeSummary>;
  initiateParentPayment(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
    input: InitiateOnlinePaymentInput,
  ): Promise<{
    paymentId: string;
    gatewayOrderId: string;
    receiptNumber: string;
    amountMinorUnits: number;
    currency: string;
  }>;
  reconcilePaymentWebhook(
    tenant: TenantContext,
    payload: PaymentWebhookPayload,
  ): Promise<{
    reconciled: boolean;
    receiptNumber: string;
    ledgerStatus: string;
  }>;
  getReceipt(
    tenant: TenantContext,
    receiptNumber: string,
    viewer: { userId: string; role: Role },
  ): Promise<DigitalReceiptView>;
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function generateReceiptNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RCPT-${datePart}-${rand}`;
}

function generateOrderId(): string {
  return `ord_${crypto.randomBytes(8).toString('hex')}`;
}

function computeLedgerStatus(
  amountDue: number,
  amountPaid: number,
  dueDate: string,
): 'pending' | 'partial' | 'paid' | 'overdue' {
  if (amountPaid >= amountDue) return 'paid';
  if (amountPaid > 0) return 'partial';
  const today = new Date().toISOString().slice(0, 10);
  return dueDate < today ? 'overdue' : 'pending';
}

export class PgFinanceService implements FinanceService {
  async getRevenueOverview(tenant: TenantContext): Promise<RevenueOverview> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const today = new Date().toISOString().slice(0, 10);

      const [totals] = await db
        .select({
          totalBilled: sql<string>`COALESCE(SUM(${studentFeeLedgers.amountDueMinorUnits}), 0)`,
          totalCollected: sql<string>`COALESCE(SUM(${studentFeeLedgers.amountPaidMinorUnits}), 0)`,
        })
        .from(studentFeeLedgers);

      const defaulters = await db
        .selectDistinct({ studentId: studentFeeLedgers.studentId })
        .from(studentFeeLedgers)
        .where(
          and(
            inArray(studentFeeLedgers.status, ['pending', 'partial', 'overdue']),
            lt(studentFeeLedgers.dueDate, today),
          ),
        );

      const totalBilledMinorUnits = Number(totals?.totalBilled ?? 0);
      const totalCollectedMinorUnits = Number(totals?.totalCollected ?? 0);

      return {
        totalBilledMinorUnits,
        totalCollectedMinorUnits,
        totalPendingMinorUnits: Math.max(0, totalBilledMinorUnits - totalCollectedMinorUnits),
        defaulterCount: defaulters.length,
        currency: 'INR',
      };
    });
  }

  async createFeeStructure(tenant: TenantContext, input: CreateFeeStructureInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [created] = await db
        .insert(feeStructures)
        .values({
          academicYearId: input.academicYearId,
          classId: input.classId ?? null,
          category: input.category,
          name: input.name,
          amountMinorUnits: input.amountMinorUnits,
          dueDate: input.dueDate,
        })
        .returning();
      return created!;
    });
  }

  async listFeeStructures(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, (db) =>
      db.select().from(feeStructures).orderBy(desc(feeStructures.dueDate)),
    );
  }

  async assignFeeLedgers(tenant: TenantContext, input: AssignFeeLedgerInput) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [structure] = await db
        .select()
        .from(feeStructures)
        .where(eq(feeStructures.id, input.feeStructureId))
        .limit(1);

      if (!structure) {
        throw new NotFoundError('Fee structure not found');
      }

      const targetStudents = input.studentId
        ? await db
            .select({ id: students.id })
            .from(students)
            .where(eq(students.id, input.studentId))
        : await db
            .select({ id: students.id })
            .from(students)
            .where(and(eq(students.classId, input.classId!), eq(students.status, 'active')));

      if (targetStudents.length === 0) {
        return { assignedCount: 0 };
      }

      // Idempotency guard: skip students who already have a ledger for this feeStructureId
      const existingLedgers = await db
        .select({ studentId: studentFeeLedgers.studentId })
        .from(studentFeeLedgers)
        .where(
          and(
            eq(studentFeeLedgers.feeStructureId, structure.id),
            inArray(
              studentFeeLedgers.studentId,
              targetStudents.map((s) => s.id),
            ),
          ),
        );
      const alreadyAssigned = new Set(existingLedgers.map((l) => l.studentId));
      const newTargets = targetStudents.filter((s) => !alreadyAssigned.has(s.id));

      if (newTargets.length === 0) {
        return { assignedCount: 0 };
      }

      const status = computeLedgerStatus(structure.amountMinorUnits, 0, structure.dueDate);
      await db.insert(studentFeeLedgers).values(
        newTargets.map((s) => ({
          studentId: s.id,
          feeStructureId: structure.id,
          category: structure.category,
          title: structure.name,
          amountDueMinorUnits: structure.amountMinorUnits,
          amountPaidMinorUnits: 0,
          dueDate: structure.dueDate,
          status,
        })),
      );

      return { assignedCount: newTargets.length };
    });
  }

  async listDefaulters(tenant: TenantContext): Promise<DefaulterItem[]> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const today = new Date().toISOString().slice(0, 10);
      const rows = await db
        .select({
          ledgerId: studentFeeLedgers.id,
          studentId: students.id,
          studentName: students.fullName,
          admissionNumber: students.admissionNumber,
          parentName: students.parentName,
          parentPhone: students.parentPhone,
          title: studentFeeLedgers.title,
          category: studentFeeLedgers.category,
          dueDate: studentFeeLedgers.dueDate,
          amountDueMinorUnits: studentFeeLedgers.amountDueMinorUnits,
          amountPaidMinorUnits: studentFeeLedgers.amountPaidMinorUnits,
          status: studentFeeLedgers.status,
        })
        .from(studentFeeLedgers)
        .innerJoin(students, eq(studentFeeLedgers.studentId, students.id))
        .where(
          and(
            inArray(studentFeeLedgers.status, ['pending', 'partial', 'overdue']),
            lt(studentFeeLedgers.dueDate, today),
          ),
        )
        .orderBy(studentFeeLedgers.dueDate);

      return rows.map((r) => ({
        ...r,
        balanceMinorUnits: Math.max(0, r.amountDueMinorUnits - r.amountPaidMinorUnits),
      }));
    });
  }

  async recordOfflinePayment(
    tenant: TenantContext,
    input: RecordOfflinePaymentInput,
    actorUserId: string,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [ledger] = await db
        .select()
        .from(studentFeeLedgers)
        .where(eq(studentFeeLedgers.id, input.ledgerId))
        .limit(1);

      if (!ledger) {
        throw new NotFoundError('Student fee ledger not found');
      }

      const remaining = ledger.amountDueMinorUnits - ledger.amountPaidMinorUnits;
      if (remaining <= 0) {
        throw new BadRequestError('This fee ledger is already paid in full');
      }
      if (input.amountMinorUnits > remaining) {
        throw new BadRequestError(`Payment exceeds remaining balance (${remaining} minor units)`);
      }

      const now = new Date();
      const newPaid = ledger.amountPaidMinorUnits + input.amountMinorUnits;
      const newStatus = computeLedgerStatus(ledger.amountDueMinorUnits, newPaid, ledger.dueDate);

      const [payment] = await db
        .insert(feePayments)
        .values({
          ledgerId: ledger.id,
          studentId: ledger.studentId,
          amountMinorUnits: input.amountMinorUnits,
          paymentMethod: input.paymentMethod,
          gatewayPaymentId: input.gatewayPaymentId ?? null,
          receiptNumber: generateReceiptNumber(),
          status: 'captured',
          paidAt: now,
          recordedByUserId: actorUserId,
        })
        .returning();

      await db
        .update(studentFeeLedgers)
        .set({
          amountPaidMinorUnits: newPaid,
          status: newStatus,
          updatedAt: now,
        })
        .where(eq(studentFeeLedgers.id, ledger.id));

      return payment!;
    });
  }

  async getParentChildFees(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
  ): Promise<ParentChildFeeSummary> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [child] = await db
        .select({ id: students.id, parentAuthUserId: students.parentAuthUserId })
        .from(students)
        .where(eq(students.id, studentId))
        .limit(1);

      if (!child) throw new NotFoundError('Student not found');
      if (child.parentAuthUserId !== parentAuthUserId) {
        throw new ForbiddenError('You can only access fee details for your own children');
      }

      const [ledgers, payments] = await Promise.all([
        db
          .select()
          .from(studentFeeLedgers)
          .where(eq(studentFeeLedgers.studentId, studentId))
          .orderBy(studentFeeLedgers.dueDate),
        db
          .select()
          .from(feePayments)
          .where(and(eq(feePayments.studentId, studentId), eq(feePayments.status, 'captured')))
          .orderBy(desc(feePayments.paidAt)),
      ]);

      let totalYearDueMinorUnits = 0;
      let totalPaidMinorUnits = 0;
      let nextDue: ParentChildFeeSummary['nextDue'] = null;

      for (const l of ledgers) {
        totalYearDueMinorUnits += l.amountDueMinorUnits;
        totalPaidMinorUnits += l.amountPaidMinorUnits;
        const balance = l.amountDueMinorUnits - l.amountPaidMinorUnits;
        if (!nextDue && balance > 0) {
          nextDue = {
            ledgerId: l.id,
            title: l.title,
            dueDate: l.dueDate,
            balanceMinorUnits: balance,
          };
        }
      }

      return {
        totalYearDueMinorUnits,
        totalPaidMinorUnits,
        remainingBalanceMinorUnits: Math.max(0, totalYearDueMinorUnits - totalPaidMinorUnits),
        nextDue,
        ledgers,
        payments,
      };
    });
  }

  async initiateParentPayment(
    tenant: TenantContext,
    parentAuthUserId: string,
    studentId: string,
    input: InitiateOnlinePaymentInput,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [child] = await db
        .select({ id: students.id, parentAuthUserId: students.parentAuthUserId })
        .from(students)
        .where(eq(students.id, studentId))
        .limit(1);

      if (!child) throw new NotFoundError('Student not found');
      if (child.parentAuthUserId !== parentAuthUserId) {
        throw new ForbiddenError('You can only pay fees for your own children');
      }

      const [ledger] = await db
        .select()
        .from(studentFeeLedgers)
        .where(and(eq(studentFeeLedgers.id, input.ledgerId), eq(studentFeeLedgers.studentId, studentId)))
        .limit(1);

      if (!ledger) throw new NotFoundError('Fee ledger not found for this student');

      const remaining = ledger.amountDueMinorUnits - ledger.amountPaidMinorUnits;
      if (remaining <= 0) throw new BadRequestError('Fee already paid in full');
      if (input.amountMinorUnits > remaining) {
        throw new BadRequestError(`Amount exceeds remaining due (${remaining} minor units)`);
      }

      const gatewayOrderId = generateOrderId();
      const receiptNumber = generateReceiptNumber();

      const [payment] = await db
        .insert(feePayments)
        .values({
          ledgerId: ledger.id,
          studentId,
          amountMinorUnits: input.amountMinorUnits,
          paymentMethod: input.paymentMethod,
          gatewayOrderId,
          receiptNumber,
          status: 'initiated',
          recordedByUserId: parentAuthUserId,
        })
        .returning();

      return {
        paymentId: payment!.id,
        gatewayOrderId,
        receiptNumber,
        amountMinorUnits: input.amountMinorUnits,
        currency: 'INR',
      };
    });
  }

  async reconcilePaymentWebhook(tenant: TenantContext, payload: PaymentWebhookPayload) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [payment] = await db
        .select()
        .from(feePayments)
        .where(eq(feePayments.gatewayOrderId, payload.gatewayOrderId))
        .limit(1);

      if (!payment) {
        throw new NotFoundError('Payment order not found');
      }

      // Idempotency: if already captured, return cleanly without double-crediting the ledger
      if (payment.status === 'captured') {
        const [ledger] = await db
          .select({ status: studentFeeLedgers.status })
          .from(studentFeeLedgers)
          .where(eq(studentFeeLedgers.id, payment.ledgerId))
          .limit(1);
        return {
          reconciled: true,
          receiptNumber: payment.receiptNumber,
          ledgerStatus: ledger?.status ?? 'paid',
        };
      }

      if (payload.status === 'failed') {
        await db
          .update(feePayments)
          .set({ status: 'failed', gatewayPaymentId: payload.gatewayPaymentId })
          .where(eq(feePayments.id, payment.id));
        return {
          reconciled: false,
          receiptNumber: payment.receiptNumber,
          ledgerStatus: 'pending',
        };
      }

      const [ledger] = await db
        .select()
        .from(studentFeeLedgers)
        .where(eq(studentFeeLedgers.id, payment.ledgerId))
        .limit(1);

      if (!ledger) throw new NotFoundError('Associated fee ledger not found');

      const now = new Date();
      const newPaid = ledger.amountPaidMinorUnits + payload.amountMinorUnits;
      const newStatus = computeLedgerStatus(ledger.amountDueMinorUnits, newPaid, ledger.dueDate);

      await db
        .update(feePayments)
        .set({
          status: 'captured',
          gatewayPaymentId: payload.gatewayPaymentId,
          paidAt: now,
        })
        .where(eq(feePayments.id, payment.id));

      await db
        .update(studentFeeLedgers)
        .set({
          amountPaidMinorUnits: newPaid,
          status: newStatus,
          updatedAt: now,
        })
        .where(eq(studentFeeLedgers.id, ledger.id));

      return {
        reconciled: true,
        receiptNumber: payment.receiptNumber,
        ledgerStatus: newStatus,
      };
    });
  }

  async getReceipt(
    tenant: TenantContext,
    receiptNumber: string,
    viewer: { userId: string; role: Role },
  ): Promise<DigitalReceiptView> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [row] = await db
        .select({
          receiptNumber: feePayments.receiptNumber,
          amountPaidMinorUnits: feePayments.amountMinorUnits,
          paymentMethod: feePayments.paymentMethod,
          gatewayPaymentId: feePayments.gatewayPaymentId,
          status: feePayments.status,
          paidAt: feePayments.paidAt,
          feeTitle: studentFeeLedgers.title,
          category: studentFeeLedgers.category,
          studentName: students.fullName,
          admissionNumber: students.admissionNumber,
          parentAuthUserId: students.parentAuthUserId,
        })
        .from(feePayments)
        .innerJoin(studentFeeLedgers, eq(feePayments.ledgerId, studentFeeLedgers.id))
        .innerJoin(students, eq(feePayments.studentId, students.id))
        .where(eq(feePayments.receiptNumber, receiptNumber))
        .limit(1);

      if (!row) throw new NotFoundError('Digital receipt not found');

      if (viewer.role === 'PARENT' && row.parentAuthUserId !== viewer.userId) {
        throw new ForbiddenError('You can only view receipts for your own children');
      }

      const [settings] = await db
        .select({ schoolName: schoolSettings.schoolName })
        .from(schoolSettings)
        .limit(1);

      return {
        receiptNumber: row.receiptNumber,
        schoolName: settings?.schoolName ?? tenant.name,
        studentName: row.studentName,
        admissionNumber: row.admissionNumber,
        feeTitle: row.feeTitle,
        category: row.category,
        amountPaidMinorUnits: row.amountPaidMinorUnits,
        paymentMethod: row.paymentMethod,
        gatewayPaymentId: row.gatewayPaymentId,
        status: row.status,
        paidAt: row.paidAt ? row.paidAt.toISOString() : null,
      };
    });
  }
}
