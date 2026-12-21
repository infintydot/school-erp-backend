import { Hono, type Context } from 'hono';
import { okResponse } from '../../lib/dto.js';
import { requirePermission, requireRoles, requireSuperAdmin, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import { PgGlobalAuditLogger, type AuditLogger } from '../super-admin/audit.service.js';
import { extractActorMeta } from '../super-admin/super-admin.routes.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import type { AiOwnerService } from './ai-usage.owner.js';
import {
  aiSwitchSchema,
  classLimitSchema,
  classParamSchema,
  dailyLimitSchema,
  modelParamSchema,
  packageParamSchema,
  packageSchema,
  planSchema,
  rangeQuerySchema,
  rateSchema,
  schoolParamSchema,
  studentParamSchema,
  subjectParamSchema,
  teacherUsageQuerySchema,
} from './ai-usage.schemas.js';
import type { AiUsageService } from './ai-usage.service.js';
import type { PlanInput } from './ai-usage.store.js';

function actorOf(c: Context<AppEnv>): TeachersActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

/** Platform owner: `/api/v1/super-admin/ai/usage/*`. Plan and price changes are written to the audit log. */
export function createAiUsageAdminRoutes(
  service: AiOwnerService,
  audit: AuditLogger = new PgGlobalAuditLogger(),
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireSuperAdmin());

  routes.get('/overview', async (c) => {
    const { range } = rangeQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.overview(range)), 200);
  });

  routes.get('/schools/:tenantId', async (c) => {
    const { tenantId } = schoolParamSchema.parse(c.req.param());
    const { range } = rangeQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.school(tenantId, range)), 200);
  });

  routes.put('/rates/:model', async (c) => {
    const { model } = modelParamSchema.parse(c.req.param());
    const body = rateSchema.parse(await c.req.json());
    const rates = await service.saveRate(model, body, c.get('authUser')!.id);
    await audit.record({
      ...extractActorMeta(c),
      action: 'AI_RATE_UPDATED',
      resource: `ai-rates/${model}`,
      statusCode: 200,
      metadata: body,
    });
    return c.json(okResponse(rates), 200);
  });

  routes.post('/packages', async (c) => {
    const body = packageSchema.parse(await c.req.json());
    const packages = await service.savePackage(null, body, c.get('authUser')!.id);
    await audit.record({
      ...extractActorMeta(c),
      action: 'AI_PACKAGE_CREATED',
      resource: `ai-packages/${body.name}`,
      statusCode: 201,
      metadata: body,
    });
    return c.json(okResponse(packages), 201);
  });

  routes.put('/packages/:packageId', async (c) => {
    const { packageId } = packageParamSchema.parse(c.req.param());
    const body = packageSchema.parse(await c.req.json());
    const packages = await service.savePackage(packageId, body, c.get('authUser')!.id);
    await audit.record({
      ...extractActorMeta(c),
      action: 'AI_PACKAGE_UPDATED',
      resource: `ai-packages/${packageId}`,
      statusCode: 200,
      metadata: body,
    });
    return c.json(okResponse(packages), 200);
  });

  routes.delete('/packages/:packageId', async (c) => {
    const { packageId } = packageParamSchema.parse(c.req.param());
    const packages = await service.deletePackage(packageId);
    await audit.record({
      ...extractActorMeta(c),
      action: 'AI_PACKAGE_DELETED',
      resource: `ai-packages/${packageId}`,
      statusCode: 200,
    });
    return c.json(okResponse(packages), 200);
  });

  routes.put('/schools/:tenantId/plan', async (c) => {
    const { tenantId } = schoolParamSchema.parse(c.req.param());
    const plan: PlanInput = planSchema.parse(await c.req.json());
    const saved = await service.savePlan(tenantId, plan, c.get('authUser')!.id);
    await audit.record({
      ...extractActorMeta(c),
      tenantId,
      action: 'AI_PLAN_UPDATED',
      resource: `ai-plans/${tenantId}`,
      statusCode: 200,
      metadata: { ...plan },
    });
    return c.json(okResponse(saved), 200);
  });

  return routes;
}

/** School admin: `/api/v1/school/ai/*` */
export function createSchoolAiRoutes(service: AiUsageService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('SCHOOL_ADMIN'));

  routes.get('/usage', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { range } = rangeQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.schoolUsage(tenant, actorOf(c), range)), 200);
  });

  routes.get('/classes/:classId', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { classId } = classParamSchema.parse(c.req.param());
    const { range } = rangeQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.schoolClassUsage(tenant, actorOf(c), classId, range)), 200);
  });

  routes.put('/classes/:classId', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { classId } = classParamSchema.parse(c.req.param());
    const body = aiSwitchSchema.parse(await c.req.json());
    await service.setClass(tenant, actorOf(c), classId, body);
    return c.json(okResponse({ classId, aiEnabled: body.enabled }), 200);
  });

  routes.put('/daily-limit', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { limit } = dailyLimitSchema.parse(await c.req.json());
    await service.setDailyLimit(tenant, actorOf(c), limit);
    return c.json(okResponse({ limit }), 200);
  });

  routes.put('/classes/:classId/limit', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { classId } = classParamSchema.parse(c.req.param());
    const { creditLimit } = classLimitSchema.parse(await c.req.json());
    await service.setClassLimit(tenant, actorOf(c), classId, creditLimit);
    return c.json(okResponse({ classId, creditLimit }), 200);
  });

  routes.get('/audit', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.audit(tenant, actorOf(c))), 200);
  });

  return routes;
}

/**
 * `/api/v1/teachers/ai/*`. Subject teachers read usage. Only the class teacher of the
 * student's class (or the school admin) changes a switch.
 */
export function createTeacherAiRoutes(service: AiUsageService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession());

  routes.get('/my-classes', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.classTeacherAi(tenant, actorOf(c))), 200);
  });

  routes.get('/subjects/:subjectId', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId } = subjectParamSchema.parse(c.req.param());
    const options = teacherUsageQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.teacherSubjectUsage(tenant, actorOf(c), subjectId, options)), 200);
  });

  routes.get('/subjects/:subjectId/students/:studentId', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId, studentId } = studentParamSchema.parse(c.req.param());
    const { range } = rangeQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.teacherStudentUsage(tenant, actorOf(c), subjectId, studentId, range)), 200);
  });

  routes.put('/subjects/:subjectId/students/:studentId', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId, studentId } = studentParamSchema.parse(c.req.param());
    const body = aiSwitchSchema.parse(await c.req.json());
    await service.setStudent(tenant, actorOf(c), { studentId, subjectId, enabled: body.enabled, reason: body.reason });
    return c.json(okResponse({ studentId, subjectId, aiEnabled: body.enabled }), 200);
  });

  routes.get('/audit', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.audit(tenant, actorOf(c))), 200);
  });

  return routes;
}
