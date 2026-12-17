import { Hono, type Context } from 'hono';
import { okResponse } from '../../lib/dto.js';
import { requirePermission, requireRoles, requireSuperAdmin, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import {
  aiSwitchSchema,
  classParamSchema,
  dailyRangeSchema,
  modelParamSchema,
  planSchema,
  rateSchema,
  schoolParamSchema,
  studentParamSchema,
  subjectParamSchema,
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

/** Platform owner: `/api/v1/super-admin/ai/usage/*` */
export function createAiUsageAdminRoutes(service: AiUsageService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireSuperAdmin());

  routes.get('/overview', async (c) => c.json(okResponse(await service.ownerOverview()), 200));

  routes.put('/rates/:model', async (c) => {
    const { model } = modelParamSchema.parse(c.req.param());
    const body = rateSchema.parse(await c.req.json());
    const rates = await service.saveRate(model, body, c.get('authUser')!.id);
    return c.json(okResponse(rates), 200);
  });

  routes.put('/schools/:tenantId/plan', async (c) => {
    const { tenantId } = schoolParamSchema.parse(c.req.param());
    const body = planSchema.parse(await c.req.json());
    const plan: PlanInput = body;
    const saved = await service.savePlan(tenantId, plan, c.get('authUser')!.id);
    return c.json(okResponse(saved), 200);
  });

  routes.get('/schools/:tenantId/daily', async (c) => {
    const { tenantId } = schoolParamSchema.parse(c.req.param());
    const range = dailyRangeSchema.parse(c.req.query());
    return c.json(okResponse(await service.schoolDaily(tenantId, range.from, range.to)), 200);
  });

  return routes;
}

/** School admin: `/api/v1/school/ai/*` */
export function createSchoolAiRoutes(service: AiUsageService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('SCHOOL_ADMIN'));

  routes.get('/usage', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.schoolUsage(tenant, actorOf(c))), 200);
  });

  routes.put('/classes/:classId', requirePermission('ai_controls:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { classId } = classParamSchema.parse(c.req.param());
    const body = aiSwitchSchema.parse(await c.req.json());
    await service.setClass(tenant, actorOf(c), classId, body);
    return c.json(okResponse({ classId, aiEnabled: body.enabled }), 200);
  });

  routes.get('/audit', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.audit(tenant, actorOf(c))), 200);
  });

  return routes;
}

/** Subject teacher (and school admin): `/api/v1/teachers/ai/*` */
export function createTeacherAiRoutes(service: AiUsageService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession());

  routes.get('/subjects/:subjectId/students', requirePermission('ai_usage:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId } = subjectParamSchema.parse(c.req.param());
    return c.json(okResponse(await service.teacherSubjectStudents(tenant, actorOf(c), subjectId)), 200);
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
