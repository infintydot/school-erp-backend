import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AuthenticatedUser, ResolvedAuthContext, SessionResolver } from '../../src/auth/auth.js';
import {
  getEffectivePermissions,
  getEffectiveRoles,
  isImportantDeleteAuthorized,
  type Role,
} from '../../src/auth/roles.js';
import { loadEnv } from '../../src/config/env.js';
import type { TenantContext, TenantRepository } from '../../src/db/tenant/tenant-lookup.js';
import { InMemoryRateLimitStore } from '../../src/middleware/rate-limit.js';
import type { FinanceService } from '../../src/modules/finance/finance.service.js';
import {
  computeWorkingHours,
  type OperationsService,
} from '../../src/modules/operations/operations.service.js';
import type { TimetableService } from '../../src/modules/timetable/timetable.service.js';
import type { SchoolMasterService } from '../../src/modules/school-master/school-master.service.js';
import type { SuperAdminService } from '../../src/modules/super-admin/super-admin.service.js';
import type { TeachersService } from '../../src/modules/teachers/teachers.service.js';

const testEnv = loadEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  HOST: '127.0.0.1',
  APP_BASE_DOMAIN: 'schoolerp.local',
  CORS_ORIGINS: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
  BETTER_AUTH_SECRET: 'test-secret-key-at-least-32-characters-long',
  BETTER_AUTH_URL: 'http://localhost:3000',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '200',
  AUTH_RATE_LIMIT_MAX_REQUESTS: '50',
  LOG_LEVEL: 'silent',
});

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_ID = '22222222-2222-4222-8222-222222222222';
const CLASS_ID = '33333333-3333-4333-8333-333333333333';
const SUBJECT_ID = '44444444-4444-4444-8444-444444444444';
const STAFF_ID = '55555555-5555-4555-8555-555555555555';
const LEDGER_ID = '66666666-6666-4666-8666-666666666666';
const STRUCT_ID = '77777777-7777-4777-8777-777777777777';
const EXP_ID = '88888888-8888-4888-8888-888888888888';
const INV_ID = '99999999-9999-4999-8999-999999999999';
const ROUTE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EXAM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAY_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOTICE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NOW = new Date();

const schoolTenant: TenantContext = {
  id: TENANT_ID,
  slug: 'sunrise-school',
  schemaName: 'tenant_sunrise_school',
  name: 'Sunrise School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {
    bus_tracking: true,
    ivr_calls: true,
    whatsapp_alerts: true,
    ai_smart_notes: true,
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

function makeUser(
  id: string,
  role: Role,
  departmentPermissions: string[] = [],
  tenantId: string | null = TENANT_ID,
): AuthenticatedUser {
  return {
    id,
    email: `${id}@sunrise.test`,
    name: id,
    image: null,
    role,
    secondaryRoles: [],
    effectiveRoles: getEffectiveRoles(role),
    departmentPermissions,
    tenantId,
    isActive: true,
  };
}

const users: Record<string, AuthenticatedUser> = {
  super: makeUser('super-1', 'SUPER_ADMIN', [], null),
  admin: makeUser('admin-1', 'SCHOOL_ADMIN'),
  subAccounts: makeUser('sub-acc', 'SUB_ADMIN', ['accounts']),
  subTransport: makeUser('sub-trn', 'SUB_ADMIN', ['transport']),
  subTeachers: makeUser('sub-tch', 'SUB_ADMIN', ['teachers', 'announcements']),
  subRoles: makeUser('sub-rol', 'SUB_ADMIN', ['teachers', 'staff:roles:manage']),
  accounts: makeUser('acc-1', 'ACCOUNTS_STAFF'),
  hr: makeUser('hr-1', 'HR'),
  academic: makeUser('acad-1', 'ACADEMIC_COORDINATOR'),
  exam: makeUser('exam-1', 'EXAM_COORDINATOR'),
  classTeacher: makeUser('ct-1', 'CLASS_TEACHER'),
  subjectTeacher: makeUser('st-1', 'SUBJECT_TEACHER'),
  vanDriver: makeUser('drv-1', 'VAN_DRIVER'),
  student: makeUser('stu-1', 'STUDENT'),
  parent: makeUser('par-1', 'PARENT'),
};

const sessionResolver: SessionResolver = {
  async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
    const tok = headers.get('x-test-session');
    if (!tok || !users[tok]) return null;
    return {
      user: users[tok],
      session: { id: `sess-${tok}`, expiresAt: new Date(Date.now() + 3_600_000) },
    };
  },
};

function buildApp() {
  const store = new InMemoryRateLimitStore();

  const superAdminService = {
    async deleteTenant(tenantId: string) {
      return { deleted: true as const, id: tenantId, slug: 'sunrise-school', name: 'Sunrise School' };
    },
  } as unknown as SuperAdminService;

  const timetableService = {
    async placeLesson() {},
    async publishDraft() {},
    async discardDraft() {},
    async assignCover() {},
    async applyAutofill() {},
  } as unknown as TimetableService;

  const schoolMasterService = {
    async createClass(_t, input) {
      return { id: CLASS_ID, ...input, classTeacherStaffId: null, createdAt: NOW, updatedAt: NOW };
    },
    async deleteClass(_t, classId) {
      return { deleted: true as const, id: classId };
    },
    async getStaffRoles() {
      return {};
    },
    async setExtraRoles() {},
    async createStaff(_t, input) {
      return {
        staff: {
          id: STAFF_ID,
          authUserId: 'auth-new',
          employeeCode: input.employeeCode,
          fullName: input.fullName,
          email: input.email,
          phone: input.phone ?? null,
          designation: input.designation,
          department: input.department ?? null,
          primaryRole: input.primaryRole,
          departmentPermissions: input.departmentPermissions,
          qualification: null,
          dateOfJoining: null,
          photoUrl: null,
          isActive: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      };
    },
    async updateStaffPermissions(_t, staffId, input) {
      return {
        id: staffId,
        authUserId: 'auth-new',
        employeeCode: 'SUB-01',
        fullName: 'Sub Admin',
        email: 'sub@sunrise.test',
        phone: null,
        designation: 'Sub Admin',
        department: input.department ?? null,
        primaryRole: 'SUB_ADMIN',
        departmentPermissions: input.departmentPermissions,
        qualification: null,
        dateOfJoining: null,
        photoUrl: null,
        isActive: input.isActive ?? true,
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async deleteStaff(_t, staffId) {
      return { deleted: true as const, id: staffId };
    },
    async createAnnouncement(_t, input) {
      return {
        id: NOTICE_ID,
        title: input.title,
        body: input.body,
        category: input.category,
        targetAudience: input.targetAudience,
        targetClassId: input.targetClassId ?? null,
        publishedAt: NOW.toISOString(),
        expiresAt: null,
      };
    },
    async listAnnouncements(_t, viewerRole) {
      return [
        {
          id: NOTICE_ID,
          title: `Notice for ${viewerRole}`,
          body: 'Test notice',
          category: 'general',
          targetAudience: 'all',
          targetClassId: null,
          publishedAt: NOW.toISOString(),
          expiresAt: null,
        },
      ];
    },
    async deleteAnnouncement(_t, id) {
      return { deleted: true as const, id };
    },
  } as unknown as SchoolMasterService;

  const financeService = {
    async listFeeLedgers() {
      return [];
    },
    async listDefaulters() {
      return [];
    },
    async deleteFeeStructure(_t, id) {
      return { deleted: true as const, id };
    },
    async deleteFeeLedger(_t, id) {
      return { deleted: true as const, id };
    },
    async dispatchFeeReminders(_t, input) {
      return {
        dispatchedCount: input.channels.length,
        logs: [],
      };
    },
    async listFeeReminders() {
      return [];
    },
  } as unknown as FinanceService;

  const operationsService = {
    async recordStaffAttendance(_t, input) {
      return {
        id: 'att-1',
        ...input,
        workingHours: computeWorkingHours(input.checkInTime, input.checkOutTime),
        markedByUserId: 'hr-1',
        createdAt: NOW,
        updatedAt: NOW,
      };
    },
    async listStaffAttendance() {
      return [];
    },
    async getStaffLeaveBalances() {
      return [];
    },
    async deletePayrollRun(_t, id) {
      return { deleted: true as const, id };
    },
    async listCategories(_t, domain) {
      return domain === 'expense' ? ['Electricity', 'Custom Event'] : ['Uniform', 'Smart Boards'];
    },
    async createCategory(_t, domain, name) {
      return { domain, name };
    },
    async recordExpense(_t, input, actor) {
      return {
        id: EXP_ID,
        ...input,
        vendorName: input.vendorName ?? null,
        invoiceRef: input.invoiceRef ?? null,
        recordedByUserId: actor,
        createdAt: NOW,
      };
    },
    async listExpenses() {
      return { totalMinorUnits: 50000, items: [], categories: ['Electricity', 'Custom Event'], monthlySummary: [] };
    },
    async deleteExpense(_t, id) {
      return { deleted: true as const, id };
    },
    async createInventoryItem(_t, input) {
      return { id: INV_ID, ...input, purchaseDate: input.purchaseDate ?? '2026-12-16', createdAt: NOW, updatedAt: NOW };
    },
    async getInventoryMonthlySummary() {
      return { items: [], categories: ['Uniform', 'Smart Boards'], monthlySummary: [] };
    },
    async deleteInventoryItem(_t, id) {
      return { deleted: true as const, id };
    },
    async getDriverRoutes() {
      return [];
    },
    async ingestBusGps(_t, routeId, input) {
      return { id: 'ping-1', routeId, ...input, recordedAt: NOW };
    },
    async updateTripStatus(_t, routeId, input) {
      return {
        id: routeId,
        routeCode: 'VAN-01',
        routeName: 'North Loop',
        vehicleNumber: 'TN-01-V-1111',
        driverName: 'Ravi',
        driverPhone: '9876543210',
        driverStaffId: STAFF_ID,
        driverAuthUserId: 'drv-1',
        tripStatus: input.tripStatus,
        stops: [],
        isActive: true,
        createdAt: NOW,
      };
    },
    async deleteBusRoute(_t, id) {
      return { deleted: true as const, id };
    },
  } as unknown as OperationsService;

  const teachersService = {
    async createExam(_t, input, actor) {
      return {
        id: EXAM_ID,
        ...input,
        startTime: input.startTime ?? null,
        endTime: input.endTime ?? null,
        roomNumber: input.roomNumber ?? null,
        invigilatorStaffId: input.invigilatorStaffId ?? null,
        instructions: input.instructions ?? null,
        chapterTopic: input.chapterTopic ?? null,
        createdByUserId: actor,
        createdAt: NOW,
      };
    },
    async listExams() {
      return [];
    },
    async deleteExam(_t, id) {
      return { deleted: true as const, id };
    },
  } as unknown as TeachersService;

  const app = createApp({
    env: testEnv,
    tenantRepository: mockTenantRepo,
    superAdminService,
    schoolMasterService,
    timetableService,
    financeService,
    operationsService,
    teachersService,
    checkDbHealth: async () => ({ ok: true, latencyMs: 1 }),
    rateLimitStore: store,
    sessionResolver,
  });

  return { app, cleanup: () => store.dispose() };
}

describe('Comprehensive Roles, Sub-Admin Departments, Deletes, HR, Expenses/Inventory & Announcements', () => {
  it('computes working hours & delete authorization accurately', () => {
    expect(computeWorkingHours('08:30', '16:00')).toBe(7.5);
    expect(computeWorkingHours('09:00', null)).toBeNull();
    expect(isImportantDeleteAuthorized(['SCHOOL_ADMIN'], ['fees:manage'], [])).toBe(true);
    expect(isImportantDeleteAuthorized(['SUB_ADMIN'], ['fees:manage'], ['accounts'])).toBe(true);
    expect(isImportantDeleteAuthorized(['SUB_ADMIN'], ['fees:manage'], ['transport'])).toBe(false);
    expect(isImportantDeleteAuthorized(['ACCOUNTS_STAFF'], ['fees:manage'], [])).toBe(false);
    expect(getEffectivePermissions(['SUB_ADMIN'], ['accounts', 'transport'])).toContain('fees:manage');
    expect(getEffectivePermissions(['SUB_ADMIN'], ['accounts', 'transport'])).toContain('school:transport:manage');
  });

  it('allows SUPER_ADMIN to delete a school and blocks non-super admins', async () => {
    const { app, cleanup } = buildApp();
    expect(
      (await app.request(`/api/v1/super-admin/tenants/${TENANT_ID}`, {
        method: 'DELETE',
        headers: { 'x-test-session': 'super' },
      })).status,
    ).toBe(200);
    expect(
      (await app.request(`/api/v1/super-admin/tenants/${TENANT_ID}`, {
        method: 'DELETE',
        headers: { 'x-test-session': 'admin' },
      })).status,
    ).toBe(403);
    cleanup();
  });

  it('enforces Sub-Admin department scoping and Accounts Staff fee reminders vs delete restrictions', async () => {
    const { app, cleanup } = buildApp();
    const h = (tok: string) => ({
      'X-Tenant-Slug': 'sunrise-school',
      'x-test-session': tok,
      'content-type': 'application/json',
    });

    // Accounts Staff, Sub-Admin (accounts), and School Admin can dispatch parent reminders/calls
    for (const tok of ['accounts', 'subAccounts', 'admin']) {
      const res = await app.request('/api/v1/fees/reminders/dispatch', {
        method: 'POST',
        headers: h(tok),
        body: JSON.stringify({
          ledgerIds: [LEDGER_ID],
          channels: ['sms', 'whatsapp', 'ivr_call'],
          message: 'Please clear term fee due.',
        }),
      });
      expect(res.status).toBe(201);
    }

    // Sub-Admin (transport) and HR and Teachers are HARD-BLOCKED from fees
    for (const tok of ['subTransport', 'hr', 'academic', 'exam', 'classTeacher', 'vanDriver']) {
      expect((await app.request('/api/v1/fees/defaulters', { headers: h(tok) })).status).toBe(403);
    }

    // Important delete: School Admin & Sub-Admin (accounts) can delete fee structures; Accounts Staff CANNOT
    expect((await app.request(`/api/v1/fees/structures/${STRUCT_ID}`, { method: 'DELETE', headers: h('admin') })).status).toBe(200);
    expect((await app.request(`/api/v1/fees/structures/${STRUCT_ID}`, { method: 'DELETE', headers: h('subAccounts') })).status).toBe(200);
    expect((await app.request(`/api/v1/fees/structures/${STRUCT_ID}`, { method: 'DELETE', headers: h('accounts') })).status).toBe(403);

    // School Admin can update Sub-Admin department permissions; Sub-Admin cannot
    expect(
      (await app.request(`/api/v1/staff/${STAFF_ID}/permissions`, {
        method: 'PATCH',
        headers: h('admin'),
        body: JSON.stringify({ departmentPermissions: ['accounts', 'teachers', 'transport'] }),
      })).status,
    ).toBe(200);
    expect(
      (await app.request(`/api/v1/staff/${STAFF_ID}/permissions`, {
        method: 'PATCH',
        headers: h('subTeachers'),
        body: JSON.stringify({ departmentPermissions: ['accounts'] }),
      })).status,
    ).toBe(403);

    // Extra roles need their own permission; managing teachers is not enough
    for (const [tok, status] of [
      ['admin', 200], ['subRoles', 200], ['subTeachers', 403], ['hr', 403], ['exam', 403], ['subjectTeacher', 403],
    ] as const) {
      const saved = await app.request(`/api/v1/staff/${STAFF_ID}/roles`, {
        method: 'PUT',
        headers: h(tok),
        body: JSON.stringify({ roles: ['EXAM_COORDINATOR'] }),
      });
      expect(saved.status).toBe(status);
      expect((await app.request(`/api/v1/staff/${STAFF_ID}/roles`, { headers: h(tok) })).status).toBe(status);
    }
    const adminRole = await app.request(`/api/v1/staff/${STAFF_ID}/roles`, {
      method: 'PUT',
      headers: h('admin'),
      body: JSON.stringify({ roles: ['SCHOOL_ADMIN'] }),
    });
    expect(adminRole.status).toBeGreaterThanOrEqual(400);

    cleanup();
  });

  it('supports Academic Coordinator & Class Teacher timetables, Exam Coordinator exam timetables, HR in/out, Van Driver, dynamic categories & Announcements', async () => {
    const { app, cleanup } = buildApp();
    const h = (tok: string) => ({
      'X-Tenant-Slug': 'sunrise-school',
      'x-test-session': tok,
      'content-type': 'application/json',
    });

    // Academic Coordinator & Class Teacher both edit the draft, but only the coordinator publishes it
    const timetable = '/api/v1/academics/timetable';
    for (const [role, publishStatus] of [['academic', 200], ['classTeacher', 403]] as const) {
      const placed = await app.request(`${timetable}/classes/${CLASS_ID}/days/1/periods/1`, {
        method: 'PUT',
        headers: h(role),
        body: JSON.stringify({ subjectId: SUBJECT_ID }),
      });
      expect(placed.status).toBe(200);
      const published = await app.request(`${timetable}/draft/publish`, { method: 'POST', headers: h(role) });
      expect(published.status).toBe(publishStatus);
      const discarded = await app.request(`${timetable}/draft`, { method: 'DELETE', headers: h(role) });
      expect(discarded.status).toBe(publishStatus);
      const covered = await app.request(`${timetable}/covers`, {
        method: 'PUT',
        headers: h(role),
        body: JSON.stringify({ date: '2026-07-20', classId: CLASS_ID, periodNumber: 1, staffId: STAFF_ID }),
      });
      expect(covered.status).toBe(publishStatus);
      const filled = await app.request(`${timetable}/autofill`, {
        method: 'POST',
        headers: h(role),
        body: JSON.stringify({ lessons: [{ classId: CLASS_ID, subjectId: SUBJECT_ID, day: 1, period: 1 }] }),
      });
      expect(filled.status).toBe(publishStatus);
    }

    // Exam Coordinator can schedule school-wide exams with time & room and delete mistaken ones
    expect(
      (await app.request('/api/v1/teachers/exams', {
        method: 'POST',
        headers: h('exam'),
        body: JSON.stringify({
          academicYearId: YEAR_ID,
          classId: CLASS_ID,
          subjectId: SUBJECT_ID,
          title: 'Annual Mathematics Exam',
          examType: 'annual',
          examDate: '2026-12-22',
          startTime: '09:30',
          endTime: '12:30',
          roomNumber: 'Hall A',
          maxMarks: 100,
        }),
      })).status,
    ).toBe(201);
    expect((await app.request(`/api/v1/teachers/exams/${EXAM_ID}`, { method: 'DELETE', headers: h('exam') })).status).toBe(200);

    // HR can record Staff In/Out attendance, view leave balances; only Admin/Sub-Admin can delete payroll runs
    expect(
      (await app.request('/api/v1/hr/attendance', {
        method: 'POST',
        headers: h('hr'),
        body: JSON.stringify({
          staffId: STAFF_ID,
          attendanceDate: '2026-12-16',
          checkInTime: '08:30',
          checkOutTime: '16:00',
          status: 'present',
        }),
      })).status,
    ).toBe(201);
    expect((await app.request(`/api/v1/hr/payroll/${PAY_ID}`, { method: 'DELETE', headers: h('hr') })).status).toBe(403);
    expect((await app.request(`/api/v1/hr/payroll/${PAY_ID}`, { method: 'DELETE', headers: h('admin') })).status).toBe(200);

    // Dynamic custom categories for Expenses & Inventory + monthly view + delete guards
    expect(
      (await app.request('/api/v1/expenses', {
        method: 'POST',
        headers: h('admin'),
        body: JSON.stringify({
          category: 'Annual Day Decor',
          description: 'Stage lighting & flowers',
          amountMinorUnits: 120000,
          expenseDate: '2026-12-16',
        }),
      })).status,
    ).toBe(201);
    expect((await app.request('/api/v1/expenses/categories', { headers: h('admin') })).status).toBe(200);
    expect((await app.request(`/api/v1/expenses/${EXP_ID}`, { method: 'DELETE', headers: h('subAccounts') })).status).toBe(200);
    expect((await app.request(`/api/v1/expenses/${EXP_ID}`, { method: 'DELETE', headers: h('accounts') })).status).toBe(403);

    expect(
      (await app.request('/api/v1/inventory', {
        method: 'POST',
        headers: h('admin'),
        body: JSON.stringify({
          sku: 'SB-01',
          name: 'Smart Interactive Board',
          category: 'Smart Classroom Tech',
          quantityInStock: 5,
          reorderLevel: 1,
          unitCostMinorUnits: 4500000,
          purchaseDate: '2026-12-16',
        }),
      })).status,
    ).toBe(201);
    expect((await app.request('/api/v1/inventory/summary', { headers: h('admin') })).status).toBe(200);
    expect((await app.request(`/api/v1/inventory/${INV_ID}`, { method: 'DELETE', headers: h('admin') })).status).toBe(200);

    // Van Driver self-service + Transport Sub-Admin delete
    expect((await app.request('/api/v1/transport/driver/my-routes', { headers: h('vanDriver') })).status).toBe(200);
    expect(
      (await app.request(`/api/v1/transport/routes/${ROUTE_ID}/trip-status`, {
        method: 'PATCH',
        headers: h('vanDriver'),
        body: JSON.stringify({ tripStatus: 'pickup_started' }),
      })).status,
    ).toBe(200);
    expect((await app.request(`/api/v1/transport/routes/${ROUTE_ID}`, { method: 'DELETE', headers: h('vanDriver') })).status).toBe(403);
    expect((await app.request(`/api/v1/transport/routes/${ROUTE_ID}`, { method: 'DELETE', headers: h('subTransport') })).status).toBe(200);

    // Announcements: Sub-Admin with announcements can create & delete; drivers/teachers/parents can read
    expect(
      (await app.request('/api/v1/announcements', {
        method: 'POST',
        headers: h('subTeachers'),
        body: JSON.stringify({
          title: 'Winter Break',
          body: 'School closed Dec 25 - Jan 1.',
          category: 'holiday',
          targetAudience: 'drivers',
        }),
      })).status,
    ).toBe(201);
    expect((await app.request('/api/v1/announcements', { headers: h('vanDriver') })).status).toBe(200);
    expect((await app.request(`/api/v1/announcements/${NOTICE_ID}`, { method: 'DELETE', headers: h('subTeachers') })).status).toBe(200);

    cleanup();
  });
});
