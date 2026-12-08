import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import {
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
  createExpenseSchema,
  createInventoryItemSchema,
  createLeaveRequestSchema,
  generatePayrollSchema,
  ingestBusGpsSchema,
  reviewLeaveSchema,
} from './operations.schemas.js';
import type { OperationsService } from './operations.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

export function createOperationsRoutes(service: OperationsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession());

  // --- Staff HR & Payroll ---

  routes.post(
    '/hr/leaves',
    requireRoles('SCHOOL_ADMIN', 'CLASS_TEACHER', 'SUBJECT_TEACHER'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const body = createLeaveRequestSchema.parse(await c.req.json());
      const created = await service.createLeaveRequest(tenant, body, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
      });
      return c.json(okResponse(created), 201);
    },
  );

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

  // --- Expenses & Inventory ---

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
    const data = await service.listExpenses(tenant, category);
    return c.json(okResponse(data), 200);
  });

  routes.post('/inventory', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createInventoryItemSchema.parse(await c.req.json());
    const created = await service.createInventoryItem(tenant, body);
    return c.json(okResponse(created), 201);
  });

  routes.get('/inventory', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const items = await service.listInventory(tenant);
    return c.json(okResponse(items), 200);
  });

  routes.patch('/inventory/:itemId/stock', requirePermission('school:expenses:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const itemId = uuidSchema.parse(c.req.param('itemId'));
    const body = adjustInventorySchema.parse(await c.req.json());
    const updated = await service.adjustInventory(tenant, itemId, body);
    return c.json(okResponse(updated), 200);
  });

  // --- Transport & Live Bus Tracking (Feature-Flag Gated) ---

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

  transport.post('/assignments', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = assignStudentBusSchema.parse(await c.req.json());
    const assigned = await service.assignStudentBus(tenant, body);
    return c.json(okResponse(assigned), 201);
  });

  transport.post('/routes/:routeId/gps', requirePermission('school:transport:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const routeId = uuidSchema.parse(c.req.param('routeId'));
    const body = ingestBusGpsSchema.parse(await c.req.json());
    const ping = await service.ingestBusGps(tenant, routeId, body);
    return c.json(okResponse(ping), 201);
  });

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
