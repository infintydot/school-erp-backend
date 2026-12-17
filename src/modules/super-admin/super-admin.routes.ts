import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { okResponse, toDto, toDtoList } from '../../lib/dto.js';
import { requireSuperAdmin } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  auditLogDto,
  listAuditLogsQuerySchema,
  listTenantsQuerySchema,
  maintenanceNoticeSchema,
  onboardSchoolSchema,
  subscriptionDto,
  tenantDetailDto,
  tenantSummaryDto,
  updateFeaturesSchema,
  updateTenantStatusSchema,
  upsertSubscriptionSchema,
} from './super-admin.schemas.js';
import type { ActorMeta, SuperAdminService } from './super-admin.service.js';

const uuidParamSchema = z.string().uuid('Invalid tenantId UUID');
const dueQuerySchema = z.object({
  withinDays: z.coerce.number().int().min(1).max(90).default(7),
});

export function extractActorMeta(c: Context<AppEnv>): ActorMeta {
  const user = c.get('authUser')!;
  const forwarded = c.req.header('x-forwarded-for');
  const ipAddress = forwarded?.split(',')[0]?.trim() ?? c.req.header('x-real-ip') ?? null;
  return {
    actorId: user.id,
    actorRole: user.role,
    ipAddress,
    userAgent: c.req.header('user-agent') ?? null,
    requestId: c.get('requestId'),
  };
}

export function createSuperAdminRoutes(service: SuperAdminService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  // Hard Tier 1 gate: every route here requires platform-level SUPER_ADMIN
  routes.use('*', requireSuperAdmin());

  /**
   * GET /api/v1/super-admin/overview
   * Master SaaS metrics: tenant counts, past-due/expiring subscriptions, 24h security incidents.
   */
  routes.get('/overview', async (c) => {
    const overview = await service.getPlatformOverview();
    return c.json(okResponse(overview), 200);
  });

  /**
   * GET /api/v1/super-admin/tenants
   * Paginated school directory with status/plan/search filters.
   */
  routes.get('/tenants', async (c) => {
    const query = listTenantsQuerySchema.parse(c.req.query());
    const result = await service.listTenants(query);
    return c.json(
      okResponse(toDtoList(tenantSummaryDto.extend({ subscription: subscriptionDto.nullable().optional() }), result.items), { pagination: result.pagination }),
      200,
    );
  });

  /**
   * POST /api/v1/super-admin/tenants
   * Onboards a new school: creates isolated DB schema, runs migrations,
   * seeds feature flags + subscription, and creates initial SCHOOL_ADMIN credentials.
   */
  routes.post('/tenants', async (c) => {
    const body = onboardSchoolSchema.parse(await c.req.json());
    const result = await service.onboardSchool(body, extractActorMeta(c));

    return c.json(
      okResponse({
        tenant: toDto(tenantDetailDto, result.tenant),
        adminAccount: result.adminAccount,
      }),
      201,
    );
  });

  /**
   * GET /api/v1/super-admin/tenants/:tenantId
   */
  routes.get('/tenants/:tenantId', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const detail = await service.getTenantById(tenantId);
    return c.json(okResponse(toDto(tenantDetailDto, detail)), 200);
  });

  /**
   * PATCH /api/v1/super-admin/tenants/:tenantId/status
   * Suspend, reactivate, or archive a school tenant.
   */
  routes.patch('/tenants/:tenantId/status', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const body = updateTenantStatusSchema.parse(await c.req.json());
    const updated = await service.updateTenantStatus(tenantId, body, extractActorMeta(c));
    return c.json(okResponse(toDto(tenantSummaryDto, updated)), 200);
  });

  /**
   * DELETE /api/v1/super-admin/tenants/:tenantId
   * Permanently deletes a school tenant, its isolated schema, and all associated accounts.
   */
  routes.delete('/tenants/:tenantId', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const result = await service.deleteTenant(tenantId, extractActorMeta(c));
    return c.json(okResponse(result), 200);
  });

  /**
   * PUT /api/v1/super-admin/tenants/:tenantId/subscription
   */
  routes.put('/tenants/:tenantId/subscription', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const body = upsertSubscriptionSchema.parse(await c.req.json());
    const sub = await service.upsertSubscription(tenantId, body, extractActorMeta(c));
    return c.json(okResponse(toDto(subscriptionDto, sub)), 200);
  });

  /**
   * GET /api/v1/super-admin/subscriptions/due
   */
  routes.get('/subscriptions/due', async (c) => {
    const { withinDays } = dueQuerySchema.parse(c.req.query());
    const due = await service.listDueSubscriptions(withinDays);
    return c.json(okResponse(toDtoList(subscriptionDto, due)), 200);
  });

  /**
   * POST /api/v1/super-admin/subscriptions/enforce-overdue
   * Auto-suspends active schools whose subscription is past_due and past autoSuspendAt.
   */
  routes.post('/subscriptions/enforce-overdue', async (c) => {
    const result = await service.enforceOverdueSuspensions(extractActorMeta(c));
    return c.json(okResponse(result), 200);
  });

  /**
   * GET /api/v1/super-admin/tenants/:tenantId/features
   */
  routes.get('/tenants/:tenantId/features', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const features = await service.getTenantFeatures(tenantId);
    return c.json(okResponse({ features }), 200);
  });

  /**
   * PUT /api/v1/super-admin/tenants/:tenantId/features
   * Toggle individual modules (ai_smart_notes, ivr_calls, whatsapp_alerts, bus_tracking, etc.).
   */
  routes.put('/tenants/:tenantId/features', async (c) => {
    const tenantId = uuidParamSchema.parse(c.req.param('tenantId'));
    const body = updateFeaturesSchema.parse(await c.req.json());
    const features = await service.updateTenantFeatures(tenantId, body, extractActorMeta(c));
    return c.json(okResponse({ features }), 200);
  });

  /**
   * GET /api/v1/super-admin/audit-logs
   * Cross-tenant security & administrative audit log explorer.
   */
  routes.get('/audit-logs', async (c) => {
    const query = listAuditLogsQuerySchema.parse(c.req.query());
    const result = await service.listAuditLogs(query);
    return c.json(
      okResponse(toDtoList(auditLogDto, result.items), { pagination: result.pagination }),
      200,
    );
  });

  const noticeDto = (event: { id: string; createdAt: string; metadata: Record<string, unknown> }) => ({
    id: event.id, createdAt: event.createdAt, ...maintenanceNoticeSchema.parse(event.metadata),
  });

  routes.get('/maintenance-notices', async c => {
    const result = await service.listAuditLogs({ page: 1, limit: 50, action: 'platform.notice.published' });
    return c.json(okResponse(result.items.filter(row => row.action === 'platform.notice.published').map(noticeDto)));
  });

  routes.post('/maintenance-notices', async c => {
    const input = maintenanceNoticeSchema.parse(await c.req.json());
    const event = await service.publishNotice(input, extractActorMeta(c));
    return c.json(okResponse(noticeDto(event)), 201);
  });

  return routes;
}
