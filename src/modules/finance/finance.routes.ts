import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { UnauthorizedError } from '../../lib/errors.js';
import {
  requireFeeAccess,
  requireImportantDelete,
  requireRoles,
  requireTenantSession,
} from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  assignFeeLedgerSchema,
  createFeeStructureSchema,
  dispatchFeeReminderSchema,
  initiateOnlinePaymentSchema,
  paymentWebhookPayloadSchema,
  recordOfflinePaymentSchema,
} from './finance.schemas.js';
import { verifyWebhookSignature, type FinanceService } from './finance.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

/**
 * Server-to-server Payment Gateway Webhook Routes (`/api/v1/fees/webhooks/*`).
 * Authenticated via HMAC-SHA256 signature (`X-Payment-Signature`), mounted before
 * session-cookie middlewares so Razorpay/Cashfree/UPI callbacks work cleanly.
 */
export function createFinanceWebhookRoutes(
  service: FinanceService,
  paymentWebhookSecret: string,
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.post('/payment', async (c) => {
    const tenant = c.get('tenant')!;
    const rawBody = await c.req.text();
    const signature = c.req.header('x-payment-signature');

    if (!verifyWebhookSignature(rawBody, signature, paymentWebhookSecret)) {
      throw new UnauthorizedError('Invalid payment webhook signature');
    }

    const parsedJson = JSON.parse(rawBody) as unknown;
    const payload = paymentWebhookPayloadSchema.parse(parsedJson);
    const result = await service.reconcilePaymentWebhook(tenant, payload);
    return c.json(okResponse(result), 200);
  });

  return routes;
}

/**
 * Exclusive School Management Fee Routes (`/api/v1/fees/*`).
 * Hard Bias-Free Policy: Teachers & Students ALWAYS receive 403 Forbidden.
 */
export function createFinanceRoutes(service: FinanceService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * GET /api/v1/fees/receipts/:receiptNumber
   * Downloadable digital receipt — strictly Admin OR Parent of that child.
   */
  routes.get(
    '/receipts/:receiptNumber',
    requireTenantSession(),
    requireFeeAccess('admin_or_parent'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const receiptNumber = c.req.param('receiptNumber');
      const receipt = await service.getReceipt(tenant, receiptNumber, {
        userId: user.id,
        role: user.role,
      });
      return c.json(okResponse(receipt), 200);
    },
  );

  // --- Admin-Only Fee Management Endpoints ---
  const adminOnly = new Hono<AppEnv>();
  adminOnly.use('*', requireTenantSession(), requireFeeAccess('admin_only'));

  adminOnly.get('/overview', async (c) => {
    const tenant = c.get('tenant')!;
    const overview = await service.getRevenueOverview(tenant);
    return c.json(okResponse(overview), 200);
  });

  adminOnly.get('/structures', async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listFeeStructures(tenant);
    return c.json(okResponse(rows), 200);
  });

  adminOnly.post('/structures', async (c) => {
    const tenant = c.get('tenant')!;
    const body = createFeeStructureSchema.parse(await c.req.json());
    const created = await service.createFeeStructure(tenant, body);
    return c.json(okResponse(created), 201);
  });

  adminOnly.delete('/structures/:structureId', requireImportantDelete('fees:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const structureId = uuidSchema.parse(c.req.param('structureId'));
    const result = await service.deleteFeeStructure(tenant, structureId);
    return c.json(okResponse(result), 200);
  });

  adminOnly.get('/ledgers', async (c) => {
    const tenant = c.get('tenant')!;
    const status = c.req.query('status');
    const classId = c.req.query('classId');
    const studentId = c.req.query('studentId');
    const rows = await service.listFeeLedgers(tenant, { status, classId, studentId });
    return c.json(okResponse(rows), 200);
  });

  adminOnly.post('/ledgers/assign', async (c) => {
    const tenant = c.get('tenant')!;
    const body = assignFeeLedgerSchema.parse(await c.req.json());
    const result = await service.assignFeeLedgers(tenant, body);
    return c.json(okResponse(result), 201);
  });

  adminOnly.delete('/ledgers/:ledgerId', requireImportantDelete('fees:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const ledgerId = uuidSchema.parse(c.req.param('ledgerId'));
    const result = await service.deleteFeeLedger(tenant, ledgerId);
    return c.json(okResponse(result), 200);
  });

  adminOnly.get('/defaulters', async (c) => {
    const tenant = c.get('tenant')!;
    const defaulters = await service.listDefaulters(tenant);
    return c.json(okResponse(defaulters), 200);
  });

  adminOnly.post('/reminders/dispatch', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = dispatchFeeReminderSchema.parse(await c.req.json());
    const result = await service.dispatchFeeReminders(tenant, body, user.id);
    return c.json(okResponse(result), 201);
  });

  adminOnly.get('/reminders', async (c) => {
    const tenant = c.get('tenant')!;
    const logs = await service.listFeeReminders(tenant);
    return c.json(okResponse(logs), 200);
  });

  adminOnly.post('/payments/offline', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = recordOfflinePaymentSchema.parse(await c.req.json());
    const payment = await service.recordOfflinePayment(tenant, body, user.id);
    return c.json(okResponse(payment), 201);
  });

  routes.route('/', adminOnly);

  return routes;
}

/**
 * Parent Portal Fee Tracker & UPI/Card Checkout Routes (`/api/v1/parent/children/:studentId/fees*`).
 */
export function createParentFeeRoutes(service: FinanceService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use(
    '*',
    requireTenantSession(),
    requireFeeAccess('admin_or_parent'),
    requireRoles('PARENT'),
  );

  routes.get('/children/:studentId/fees', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const summary = await service.getParentChildFees(tenant, user.id, studentId);
    return c.json(okResponse(summary), 200);
  });

  routes.post('/children/:studentId/fees/checkout', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const body = initiateOnlinePaymentSchema.parse(await c.req.json());
    const order = await service.initiateParentPayment(tenant, user.id, studentId, body);
    return c.json(okResponse(order), 201);
  });

  return routes;
}
