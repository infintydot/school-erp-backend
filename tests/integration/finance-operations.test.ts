import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import { getEffectiveRoles } from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { FinanceService } from '../../src/modules/finance/finance.service.js';
import type { OperationsService } from '../../src/modules/operations/operations.service.js';

const WEBHOOK_SECRET = 'test-webhook-secret-key-at-least-16-chars';

const testEnv = loadEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  HOST: '127.0.0.1',
  APP_BASE_DOMAIN: 'schoolerp.local',
  CORS_ORIGINS: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
  BETTER_AUTH_SECRET: 'test-secret-key-at-least-32-characters-long',
  BETTER_AUTH_URL: 'http://localhost:3000',
  PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET,
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '100',
  AUTH_RATE_LIMIT_MAX_REQUESTS: '15',
  LOG_LEVEL: 'silent',
});

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_ID = '22222222-2222-4222-8222-222222222222';
const LEDGER_ID = '33333333-3333-4333-8333-333333333333';
const STUDENT_ID = '44444444-4444-4444-8444-444444444444';
const STAFF_ID = '55555555-5555-4555-8555-555555555555';
const LEAVE_ID = '66666666-6666-4666-8666-666666666666';
const ITEM_ID = '77777777-7777-4777-8777-777777777777';
const ROUTE_ID = '88888888-8888-4888-8888-888888888888';
const NOW = new Date();

const schoolTenant: TenantContext = {
  id: TENANT_ID,
  slug: 'st-marys',
  schemaName: 'tenant_st_marys',
  name: 'St. Marys School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {
    bus_tracking: true,
    ivr_calls: true,
    whatsapp_alerts: true,
  },
};

const mockTenantRepo: TenantRepository = {
  async findBySlug(slug: string) {
    return slug === schoolTenant.slug ? schoolTenant : null;
  },
  async findByCustomDomain() {
    return null;
  },
};

const sessionResolver: SessionResolver = {
  async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
    const token = headers.get('x-test-session');
    if (token === 'admin') {
      return {
        user: {
          id: 'u-admin',
          email: 'admin@school.test',
          name: 'Admin',
          image: null,
          role: 'SCHOOL_ADMIN',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('SCHOOL_ADMIN'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-1', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'teacher') {
      return {
        user: {
          id: 'u-teacher',
          email: 'teacher@school.test',
          name: 'Teacher',
          image: null,
          role: 'CLASS_TEACHER',
          secondaryRoles: ['SUBJECT_TEACHER'],
          effectiveRoles: getEffectiveRoles('CLASS_TEACHER', ['SUBJECT_TEACHER']),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-2', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'parent') {
      return {
        user: {
          id: 'u-parent',
          email: 'parent@school.test',
          name: 'Parent',
          image: null,
          role: 'PARENT',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('PARENT'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-3', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    if (token === 'student') {
      return {
        user: {
          id: 'u-student',
          email: 'student@school.test',
          name: 'Student',
          image: null,
          role: 'STUDENT',
          secondaryRoles: [],
          effectiveRoles: getEffectiveRoles('STUDENT'),
          tenantId: TENANT_ID,
          isActive: true,
        },
        session: { id: 's-4', expiresAt: new Date(Date.now() + 3_600_000) },
      };
    }
    return null;
  },
};

function createMockFinanceService(): FinanceService {
  return {
    async getRevenueOverview() {
      return {
        totalBilledMinorUnits: 10_000_000,
        totalCollectedMinorUnits: 7_500_000,
        totalPendingMinorUnits: 2_500_000,
        defaulterCount: 4,
        currency: 'INR',
      };
    },
    async createFeeStructure(_t, input) {
      return {
        id: '99999999-9999-4999-8999-999999999999',
        academicYearId: input.academicYearId,
        classId: input.classId ?? null,
        category: input.category,
        name: input.name,
        amountMinorUnits: input.amountMinorUnits,
        dueDate: input.dueDate,
        createdAt: NOW,
      };
    },
    async listFeeStructures() {
      return [];
    },
    async assignFeeLedgers() {
      return { assignedCount: 35 };
    },
    async listDefaulters() {
      return [];
    },
    async recordOfflinePayment(_t, input, actor) {
      return {
        id: '10101010-1010-4010-8010-101010101010',
        ledgerId: input.ledgerId,
        studentId: STUDENT_ID,
        amountMinorUnits: input.amountMinorUnits,
        paymentMethod: input.paymentMethod,
        gatewayOrderId: null,
        gatewayPaymentId: input.gatewayPaymentId ?? null,
        receiptNumber: 'RCPT-20260715-ABC123',
        status: 'captured',
        paidAt: NOW,
        recordedByUserId: actor,
        createdAt: NOW,
      };
    },
    async getParentChildFees() {
      return {
        totalYearDueMinorUnits: 3_000_000,
        totalPaidMinorUnits: 1_500_000,
        remainingBalanceMinorUnits: 1_500_000,
        nextDue: {
          ledgerId: LEDGER_ID,
          title: 'Term 2 Tuition Fee',
          dueDate: '2026-08-10',
          balanceMinorUnits: 1_500_000,
        },
        ledgers: [],
        payments: [],
      };
    },
    async initiateParentPayment(_t, _p, _s, input) {
      return {
        paymentId: '20202020-2020-4020-8020-202020202020',
        gatewayOrderId: 'ord_upi_001',
        receiptNumber: 'RCPT-20260715-UPI001',
        amountMinorUnits: input.amountMinorUnits,
        currency: 'INR',
      };
    },
    async reconcilePaymentWebhook() {
      return {
        reconciled: true,
        receiptNumber: 'RCPT-20260715-UPI001',
        ledgerStatus: 'paid',
      };
    },
    async getReceipt(_t, receiptNumber) {
      return {
        receiptNumber,
        schoolName: 'St. Marys School',
        studentName: 'Arjun',
        admissionNumber: 'ADM-01',
        feeTitle: 'Term 2 Tuition Fee',
        category: 'term',
        amountPaidMinorUnits: 1_500_000,
        paymentMethod: 'upi',
        gatewayPaymentId: 'pay_upi_999',
        status: 'captured',
        paidAt: NOW.toISOString(),
      };
    },
  };
}

function createMockOperationsService(): OperationsService {
  return {
    async createLeaveRequest(_t, input) {
      return {
        id: LEAVE_ID,
        ...input,
        status: 'pending',
        reviewedByUserId: null,
        reviewedAt: null,
        createdAt: NOW,
      };
    },
    async listLeaveRequests() {
      return [];
    },
    async listMyLeaveRequests() {
      return [];
    },
    async getMyLeaveBalance() {
      return null;
    },
    async reviewLeaveRequest(_t, leaveId, input, reviewer) {
      return {
        id: leaveId,
        staffId: STAFF_ID,
        leaveType: 'casual',
        startDate: '2026-07-20',
        endDate: '2026-07-21',
        daysCount: 2,
        reason: 'Family event',
        status: input.status,
        reviewedByUserId: reviewer,
        reviewedAt: NOW,
        createdAt: NOW,
      };
    },
    async generatePayroll(_t, input) {
      return {
        id: '30303030-3030-4030-8030-303030303030',
        staffId: input.staffId,
        payMonth: input.payMonth,
        workingDays: input.workingDays,
        lopDays: input.lopDays,
        grossMinorUnits: input.grossMinorUnits,
        lopDeductionMinorUnits: 0,
        pfDeductionMinorUnits: 600_000,
        otherDeductionsMinorUnits: 0,
        netMinorUnits: input.grossMinorUnits - 600_000,
        status: input.markAsPaid ? 'paid' : 'finalized',
        payslipNumber: 'PAY-202607-ABC123',
        paidAt: input.markAsPaid ? NOW : null,
        createdAt: NOW,
      };
    },
    async listPayrollRuns() {
      return [];
    },
    async recordExpense(_t, input, actor) {
      return {
        id: '40404040-4040-4040-8040-404040404040',
        category: input.category,
        description: input.description,
        amountMinorUnits: input.amountMinorUnits,
        expenseDate: input.expenseDate,
        vendorName: input.vendorName ?? null,
        invoiceRef: input.invoiceRef ?? null,
        recordedByUserId: actor,
        createdAt: NOW,
      };
    },
    async listExpenses() {
      return { totalMinorUnits: 0, items: [] };
    },
    async createInventoryItem(_t, input) {
      return {
        id: ITEM_ID,
        ...input,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async listInventory() {
      return [];
    },
    async adjustInventory(_t, itemId, input) {
      return {
        id: itemId,
        sku: 'UNI-M-01',
        name: 'Uniform Shirt M',
        category: 'uniform',
        quantityInStock: 50 + input.delta,
        reorderLevel: 10,
        unitCostMinorUnits: 45_000,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async createBusRoute(_t, input) {
      return {
        id: ROUTE_ID,
        ...input,
        isActive: true,
        createdAt: NOW,
      };
    },
    async listBusRoutes() {
      return [];
    },
    async assignStudentBus(_t, input) {
      return {
        id: '50505050-5050-4050-8050-505050505050',
        ...input,
        createdAt: NOW,
      };
    },
    async ingestBusGps(_t, routeId, input) {
      return {
        id: '60606060-6060-4060-8060-606060606060',
        routeId,
        ...input,
        recordedAt: NOW,
      };
    },
    async getRouteLiveLocation() {
      return {
        route: {
          id: ROUTE_ID,
          routeCode: 'BUS-01',
          routeName: 'Adyar Express',
          vehicleNumber: 'TN09AB1234',
          driverName: 'Kumar',
          driverPhone: '+919999999999',
          stops: [],
        },
        latestPosition: {
          latitude: 13.0067,
          longitude: 80.2573,
          speedKmh: 32,
          heading: 90,
          recordedAt: NOW.toISOString(),
        },
      };
    },
    async getParentChildLiveBus() {
      return {
        route: {
          id: ROUTE_ID,
          routeCode: 'BUS-01',
          routeName: 'Adyar Express',
          vehicleNumber: 'TN09AB1234',
          driverName: 'Kumar',
          driverPhone: '+919999999999',
          stops: [],
        },
        pickupStopName: 'Adyar Depot',
        dropStopName: 'Adyar Depot',
        latestPosition: {
          latitude: 13.0067,
          longitude: 80.2573,
          speedKmh: 32,
          heading: 90,
          recordedAt: NOW.toISOString(),
        },
      };
    },
  };
}

describe('Phase 7: Tier 2B Finance, UPI Reconciliation, HR/Payroll, Inventory & Live Bus', () => {
  function buildTestApp() {
    const store = new InMemoryRateLimitStore();
    const app = createApp({
      env: testEnv,
      tenantRepository: mockTenantRepo,
      financeService: createMockFinanceService(),
      operationsService: createMockOperationsService(),
      checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
      rateLimitStore: store,
      sessionResolver,
    });
    return { app, cleanup: () => store.dispose() };
  }

  it('strictly hides ALL fee endpoints from Teachers and Students (Bias-Free Policy)', async () => {
    const { app, cleanup } = buildTestApp();

    for (const token of ['teacher', 'student']) {
      const headers = { 'X-Tenant-Slug': 'st-marys', 'x-test-session': token };
      expect((await app.request('/api/v1/fees/overview', { headers })).status).toBe(403);
      expect((await app.request('/api/v1/fees/defaulters', { headers })).status).toBe(403);
      expect((await app.request('/api/v1/fees/receipts/RCPT-20260715-UPI001', { headers })).status).toBe(403);
    }

    cleanup();
  });

  it('supports Admin Fee Management, Parent UPI Checkout, and HMAC-Verified Auto-Reconciliation', async () => {
    const { app, cleanup } = buildTestApp();
    const adminHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'admin',
      'content-type': 'application/json',
    };
    const parentHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'parent',
      'content-type': 'application/json',
    };

    // Admin creates fee structure & views revenue overview
    expect(
      (
        await app.request('/api/v1/fees/structures', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            academicYearId: YEAR_ID,
            category: 'term',
            name: 'Term 2 Tuition Fee',
            amountMinorUnits: 1_500_000,
            dueDate: '2026-08-10',
          }),
        })
      ).status,
    ).toBe(201);
    expect((await app.request('/api/v1/fees/overview', { headers: adminHeaders })).status).toBe(200);

    // Parent views fees & initiates UPI checkout
    expect(
      (await app.request(`/api/v1/parent/children/${STUDENT_ID}/fees`, { headers: parentHeaders })).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/v1/parent/children/${STUDENT_ID}/fees/checkout`, {
          method: 'POST',
          headers: parentHeaders,
          body: JSON.stringify({
            ledgerId: LEDGER_ID,
            amountMinorUnits: 1_500_000,
            paymentMethod: 'upi',
          }),
        })
      ).status,
    ).toBe(201);

    // Payment Webhook: invalid signature -> 401
    const webhookBody = JSON.stringify({
      gatewayOrderId: 'ord_upi_001',
      gatewayPaymentId: 'pay_upi_999',
      amountMinorUnits: 1_500_000,
      status: 'captured',
    });
    expect(
      (
        await app.request('/api/v1/fees/webhooks/payment', {
          method: 'POST',
          headers: {
            'X-Tenant-Slug': 'st-marys',
            'content-type': 'application/json',
            'x-payment-signature': 'bad-sig',
          },
          body: webhookBody,
        })
      ).status,
    ).toBe(401);

    // Payment Webhook: valid HMAC-SHA256 signature -> 200 auto-reconciled
    const validSig = crypto.createHmac('sha256', WEBHOOK_SECRET).update(webhookBody).digest('hex');
    const webhookRes = await app.request('/api/v1/fees/webhooks/payment', {
      method: 'POST',
      headers: {
        'X-Tenant-Slug': 'st-marys',
        'content-type': 'application/json',
        'x-payment-signature': validSig,
      },
      body: webhookBody,
    });
    expect(webhookRes.status).toBe(200);

    // Parent downloads digital receipt
    expect(
      (await app.request('/api/v1/fees/receipts/RCPT-20260715-UPI001', { headers: parentHeaders })).status,
    ).toBe(200);

    cleanup();
  });

  it('supports HR Leave/Payroll, Expenses, Inventory, and Live Bus GPS Tracking', async () => {
    const { app, cleanup } = buildTestApp();
    const adminHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'admin',
      'content-type': 'application/json',
    };
    const teacherHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'teacher',
      'content-type': 'application/json',
    };
    const parentHeaders = {
      'X-Tenant-Slug': 'st-marys',
      'x-test-session': 'parent',
    };

    // Teacher applies for leave; Admin approves & runs payroll
    expect(
      (
        await app.request('/api/v1/hr/leaves', {
          method: 'POST',
          headers: teacherHeaders,
          body: JSON.stringify({
            staffId: STAFF_ID,
            leaveType: 'casual',
            startDate: '2026-07-20',
            endDate: '2026-07-21',
            daysCount: 2,
            reason: 'Family function',
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await app.request(`/api/v1/hr/leaves/${LEAVE_ID}`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({ status: 'approved' }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request('/api/v1/hr/payroll/generate', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            staffId: STAFF_ID,
            payMonth: '2026-07',
            grossMinorUnits: 5_000_000,
            lopDays: 0,
            pfPercentage: 12,
            markAsPaid: true,
          }),
        })
      ).status,
    ).toBe(201);

    // Expenses & Inventory
    expect(
      (
        await app.request('/api/v1/expenses', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            category: 'bus_fuel',
            description: 'Diesel refill Bus 01',
            amountMinorUnits: 450_000,
            expenseDate: '2026-07-15',
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await app.request(`/api/v1/inventory/${ITEM_ID}/stock`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({ delta: -5 }),
        })
      ).status,
    ).toBe(200);

    // Transport GPS ingestion & Parent live tracking
    expect(
      (
        await app.request(`/api/v1/transport/routes/${ROUTE_ID}/gps`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ latitude: 13.0067, longitude: 80.2573, speedKmh: 32, heading: 90 }),
        })
      ).status,
    ).toBe(201);

    // A phone that reports no speed or heading, and a bus standing still, are both accepted
    for (const body of [
      { latitude: 12.5, longitude: 79.5 },
      { latitude: 12.5, longitude: 79.5, speedKmh: 0 },
    ]) {
      const res = await app.request(`/api/v1/transport/routes/${ROUTE_ID}/gps`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
    }

    // A ping without a position is rejected
    expect(
      (
        await app.request(`/api/v1/transport/routes/${ROUTE_ID}/gps`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ speedKmh: 20 }),
        })
      ).status,
    ).toBe(400);

    // Stops can be saved by name, without made-up coordinates
    const routeRes = await app.request('/api/v1/transport/routes', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        routeCode: 'BUS-02',
        routeName: 'LB Road',
        vehicleNumber: 'TN09AB1235',
        driverName: 'Kumar',
        driverPhone: '+919999999999',
        stops: [{ name: 'Adyar Signal', seq: 1, etaMinutes: 10 }],
      }),
    });
    expect(routeRes.status).toBe(201);
    const routeBody = (await routeRes.json()) as { data: { stops: unknown[] } };
    expect(routeBody.data.stops).toEqual([{ name: 'Adyar Signal', seq: 1, etaMinutes: 10 }]);

    expect(
      (await app.request(`/api/v1/parent/children/${STUDENT_ID}/bus-live`, { headers: parentHeaders })).status,
    ).toBe(200);

    cleanup();
  });
});
