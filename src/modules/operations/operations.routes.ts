import { Hono } from 'hono';
import { z } from 'zod';
import { STAFF_ROLES } from '../../auth/roles.js';
import { okResponse } from '../../lib/dto.js';
import {
  requireAnyPermission,
  requireImportantDelete,
  requirePermission,
  requireRoles,
  requireTenantSession,
} from '../../middleware/auth.js';
import { requireTenantFeature } from '../../middleware/tenant-resolver.js';
import type { AppEnv } from '../../types/hono.js';
import {
  adjustInventorySchema,
  assignStudentBusSchema,
  createBusRouteSchema,
  createCategorySchema,
  createExpenseSchema,
  createHolidaySchema,
  createInventoryItemSchema,
  createLeaveRequestSchema,
  generatePayrollSchema,
  ingestBusGpsSchema,
  recordStaffAttendanceSchema,
  reviewLeaveSchema,
  updateTripStatusSchema,
  upsertSalaryStructureSchema,
} from './operations.schemas.js';
import type { OperationsService } from './operations.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

export function createOperationsRoutes(service: OperationsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession());

  // =========================================================================
  // Staff HR, Attendance (In & Out), Leaves, Salary Structures & Payroll
  // =========================================================================

  routes.post('/hr/leaves', requireRoles(...STAFF_ROLES), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createLeaveRequestSchema.parse(await c.req.json());
    const created = await service.createLeaveRequest(tenant, body, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(created), 201);
  });

  routes.get('/hr/leaves', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const status = c.req.query('status');
    const rows = await service.listLeaveRequests(tenant, status);
    return c.json(okResponse(rows), 200);
  });

  routes.patch('/hr/leaves/:leaveId', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const leaveId = uuidSchema.parse(c.req.param('leaveId'));
    const body = reviewLeaveSchema.parse(await c.req.json());
    const updated = await service.reviewLeaveRequest(tenant, leaveId, body, user.id);
    return c.json(okResponse(updated), 200);
  });

  routes.delete('/hr/leaves/:leaveId', requireRoles(...STAFF_ROLES), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const leaveId = uuidSchema.parse(c.req.param('leaveId'));
    const result = await service.deleteLeaveRequest(tenant, leaveId, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(result), 200);
  });

  routes.get('/hr/leave-balances', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const rawYear = c.req.query('year');
    const year = rawYear ? Number(rawYear) : new Date().getFullYear();
    const balances = await service.getStaffLeaveBalances(
      tenant,
      Number.isFinite(year) ? year : new Date().getFullYear(),
    );
    return c.json(okResponse(balances), 200);
  });

  routes.get('/hr/my-leaves', requireRoles(...STAFF_ROLES), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const rows = await service.listMyLeaveRequests(tenant, user.id);
    return c.json(okResponse(rows), 200);
  });

  routes.get('/hr/my-leave-balance', requireRoles(...STAFF_ROLES), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const rawYear = c.req.query('year');
    const year = rawYear ? Number(rawYear) : new Date().getFullYear();
    const balance = await service.getMyLeaveBalance(
      tenant,
      user.id,
      Number.isFinite(year) ? year : new Date().getFullYear(),
    );
    return c.json(okResponse(balance), 200);
  });

  // Staff In & Out Attendance
  routes.post('/hr/attendance', requireRoles(...STAFF_ROLES), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = recordStaffAttendanceSchema.parse(await c.req.json());
    const saved = await service.recordStaffAttendance(tenant, body, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(saved), 201);
  });

  routes.get('/hr/attendance', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const date = c.req.query('date');
    const month = c.req.query('month');
    const staffId = c.req.query('staffId');
    const rows = await service.listStaffAttendance(tenant, { date, month, staffId });
    return c.json(okResponse(rows), 200);
  });

  routes.delete('/hr/attendance/:attendanceId', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const attendanceId = uuidSchema.parse(c.req.param('attendanceId'));
    const result = await service.deleteStaffAttendance(tenant, attendanceId);
    return c.json(okResponse(result), 200);
  });

  // Staff Salary Structures
  routes.get('/hr/salary-structures', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listSalaryStructures(tenant);
    return c.json(okResponse(rows), 200);
  });

  routes.put(
    '/hr/salary-structures/:staffId',
    requirePermission('school:hr:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const staffId = uuidSchema.parse(c.req.param('staffId'));
      const body = upsertSalaryStructureSchema.parse(await c.req.json());
      const saved = await service.upsertSalaryStructure(tenant, staffId, body);
      return c.json(okResponse(saved), 200);
    },
  );

  // School Holidays Calendar
  routes.get('/hr/holidays', async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listHolidays(tenant);
    return c.json(okResponse(rows), 200);
  });

  routes.post('/hr/holidays', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createHolidaySchema.parse(await c.req.json());
    const created = await service.createHoliday(tenant, body);
    return c.json(okResponse(created), 201);
  });

  routes.delete('/hr/holidays/:holidayId', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const holidayId = uuidSchema.parse(c.req.param('holidayId'));
    const result = await service.deleteHoliday(tenant, holidayId);
    return c.json(okResponse(result), 200);
  });

  // Payroll Runs
  routes.post('/hr/payroll/generate', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = generatePayrollSchema.parse(await c.req.json());
    const run = await service.generatePayroll(tenant, body);
    return c.json(okResponse(run), 201);
  });

  routes.get('/hr/payroll', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const payMonth = c.req.query('payMonth');
    const runs = await service.listPayrollRuns(tenant, payMonth);
    return c.json(okResponse(runs), 200);
  });

  routes.patch('/hr/payroll/:payrollId/pay', requirePermission('school:hr:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const payrollId = uuidSchema.parse(c.req.param('payrollId'));
    const updated = await service.markPayrollPaid(tenant, payrollId);
    return c.json(okResponse(updated), 200);
  });

  routes.delete(
    '/hr/payroll/:payrollId',
    requireImportantDelete('school:hr:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const payrollId = uuidSchema.parse(c.req.param('payrollId'));
      const result = await service.deletePayrollRun(tenant, payrollId);
      return c.json(okResponse(result), 200);
    },
  );

  // =========================================================================
  // Expenses (Separate Module + Dynamic Categories + Monthly Summary)
  // =========================================================================

  routes.get('/expenses/categories', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const categories = await service.listCategories(tenant, 'expense');
    return c.json(okResponse(categories), 200);
  });

  routes.post('/expenses/categories', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createCategorySchema.parse(await c.req.json());
    const saved = await service.createCategory(tenant, 'expense', body.name);
    return c.json(okResponse(saved), 201);
  });

  routes.post('/expenses', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createExpenseSchema.parse(await c.req.json());
    const created = await service.recordExpense(tenant, body, user.id);
    return c.json(okResponse(created), 201);
  });

  routes.get('/expenses', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const category = c.req.query('category');
    const month = c.req.query('month');
    const data = await service.listExpenses(tenant, category, month);
    return c.json(okResponse(data), 200);
  });

  routes.delete(
    '/expenses/:expenseId',
    requireImportantDelete('school:expenses:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const expenseId = uuidSchema.parse(c.req.param('expenseId'));
      const result = await service.deleteExpense(tenant, expenseId);
      return c.json(okResponse(result), 200);
    },
  );

  // =========================================================================
  // Inventory (Separate Module + Dynamic Categories + Monthly Summary)
  // =========================================================================

  routes.get(
    '/inventory/categories',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const categories = await service.listCategories(tenant, 'inventory');
      return c.json(okResponse(categories), 200);
    },
  );

  routes.post(
    '/inventory/categories',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createCategorySchema.parse(await c.req.json());
      const saved = await service.createCategory(tenant, 'inventory', body.name);
      return c.json(okResponse(saved), 201);
    },
  );

  routes.get(
    '/inventory/summary',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const category = c.req.query('category');
      const month = c.req.query('month');
      const data = await service.getInventoryMonthlySummary(tenant, { category, month });
      return c.json(okResponse(data), 200);
    },
  );

  routes.post(
    '/inventory',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createInventoryItemSchema.parse(await c.req.json());
      const created = await service.createInventoryItem(tenant, body);
      return c.json(okResponse(created), 201);
    },
  );

  routes.get(
    '/inventory',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const category = c.req.query('category');
      const month = c.req.query('month');
      const items = await service.listInventory(tenant, { category, month });
      return c.json(okResponse(items), 200);
    },
  );

  routes.patch(
    '/inventory/:itemId/stock',
    requireAnyPermission('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const itemId = uuidSchema.parse(c.req.param('itemId'));
      const body = adjustInventorySchema.parse(await c.req.json());
      const updated = await service.adjustInventory(tenant, itemId, body);
      return c.json(okResponse(updated), 200);
    },
  );

  routes.delete(
    '/inventory/:itemId',
    requireImportantDelete('school:expenses:manage', 'school:inventory:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const itemId = uuidSchema.parse(c.req.param('itemId'));
      const result = await service.deleteInventoryItem(tenant, itemId);
      return c.json(okResponse(result), 200);
    },
  );

  // =========================================================================
  // Transport, Van Drivers & Live Bus Tracking (Feature-Flag Gated)
  // =========================================================================

  const transport = new Hono<AppEnv>();
  transport.use('*', requireTenantFeature('bus_tracking'));

  transport.post('/routes', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createBusRouteSchema.parse(await c.req.json());
    const created = await service.createBusRoute(tenant, body);
    return c.json(okResponse(created), 201);
  });

  transport.get('/routes', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listBusRoutes(tenant);
    return c.json(okResponse(rows), 200);
  });

  transport.delete(
    '/routes/:routeId',
    requireImportantDelete('school:transport:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const routeId = uuidSchema.parse(c.req.param('routeId'));
      const result = await service.deleteBusRoute(tenant, routeId);
      return c.json(okResponse(result), 200);
    },
  );

  transport.get('/assignments', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const routeId = c.req.query('routeId');
    const rows = await service.listStudentBusAssignments(tenant, routeId);
    return c.json(okResponse(rows), 200);
  });

  transport.post('/assignments', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = assignStudentBusSchema.parse(await c.req.json());
    const assigned = await service.assignStudentBus(tenant, body);
    return c.json(okResponse(assigned), 201);
  });

  transport.delete(
    '/assignments/:assignmentId',
    requireImportantDelete('school:transport:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const assignmentId = uuidSchema.parse(c.req.param('assignmentId'));
      const result = await service.deleteStudentBusAssignment(tenant, assignmentId);
      return c.json(okResponse(result), 200);
    },
  );

  // Van Driver self-service routes
  transport.get(
    '/driver/my-routes',
    requireAnyPermission('transport:driver:self', 'school:transport:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const data = await service.getDriverRoutes(tenant, user.id);
      return c.json(okResponse(data), 200);
    },
  );

  transport.post(
    '/routes/:routeId/gps',
    requireAnyPermission('school:transport:manage', 'transport:driver:self'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const routeId = uuidSchema.parse(c.req.param('routeId'));
      const body = ingestBusGpsSchema.parse(await c.req.json());
      const ping = await service.ingestBusGps(tenant, routeId, body, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(ping), 201);
    },
  );

  transport.patch(
    '/routes/:routeId/trip-status',
    requireAnyPermission('school:transport:manage', 'transport:driver:self'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const routeId = uuidSchema.parse(c.req.param('routeId'));
      const body = updateTripStatusSchema.parse(await c.req.json());
      const updated = await service.updateTripStatus(tenant, routeId, body, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(updated), 200);
    },
  );

  transport.get('/routes/:routeId/live', requirePermission('bus:track_live'), async (c) => {
    const tenant = c.get('tenant')!;
    const routeId = uuidSchema.parse(c.req.param('routeId'));
    const live = await service.getRouteLiveLocation(tenant, routeId);
    return c.json(okResponse(live), 200);
  });

  routes.route('/transport', transport);

  return routes;
}

/**
 * Parent Portal Live Bus Tracking Route (`/api/v1/parent/children/:studentId/bus-live`).
 */
export function createParentBusRoutes(service: OperationsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use(
    '*',
    requireTenantSession(),
    requireRoles('PARENT'),
    requireTenantFeature('bus_tracking'),
  );

  routes.get('/children/:studentId/bus-live', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const live = await service.getParentChildLiveBus(tenant, user.id, studentId);
    return c.json(okResponse(live), 200);
  });

  return routes;
}
