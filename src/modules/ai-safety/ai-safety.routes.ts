import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { requirePermission, requireRoles, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import { REPORT_REASONS } from './ai-safety.rules.js';
import type { AiSafetyService } from './ai-safety.service.js';

const uuid = z.string().uuid('Invalid id');
const grantedSchema = z.object({ granted: z.boolean() });
const reportSchema = z.object({
  messageId: uuid,
  reason: z.enum(REPORT_REASONS),
  note: z.string().trim().max(500).nullable().optional(),
});
const recordSchema = z.object({ studentIds: z.array(uuid).min(1, 'Choose a student').max(200), granted: z.boolean() });
const reviewSchema = z.object({ note: z.string().trim().min(3, 'Write what was done').max(1000) });
const flagQuerySchema = z.object({ show: z.enum(['open', 'all']).default('open') });

function actorOf(c: Context<AppEnv>): TeachersActor {
  const user = c.get('authUser')!;
  return { userId: user.id, effectiveRoles: user.effectiveRoles, departmentPermissions: user.departmentPermissions };
}

/** Student: `/api/v1/student/ai-safety/*` */
export function createStudentAiSafetyRoutes(service: AiSafetyService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('STUDENT'));

  routes.post('/notice', async (c) => {
    await service.acceptNotice(c.get('tenant')!, c.get('authUser')!.id);
    return c.json(okResponse({ noticeAccepted: true }), 200);
  });

  routes.post('/reports', async (c) => {
    const body = reportSchema.parse(await c.req.json());
    await service.reportAnswer(c.get('tenant')!, c.get('authUser')!.id, body);
    return c.json(okResponse({ reported: true }), 201);
  });

  return routes;
}

/** Parent, own children only: `/api/v1/parent/ai-safety/*` */
export function createParentAiSafetyRoutes(service: AiSafetyService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('PARENT'));

  routes.get('/children/:studentId', async (c) => {
    const studentId = uuid.parse(c.req.param('studentId'));
    return c.json(okResponse(await service.childConsent(c.get('tenant')!, c.get('authUser')!.id, studentId)), 200);
  });

  routes.put('/children/:studentId', async (c) => {
    const studentId = uuid.parse(c.req.param('studentId'));
    const { granted } = grantedSchema.parse(await c.req.json());
    await service.setChildConsent(c.get('tenant')!, c.get('authUser')!.id, studentId, granted);
    return c.json(okResponse({ studentId, granted }), 200);
  });

  return routes;
}

/** School admin and class teachers: `/api/v1/school/ai-safety/*`. Consent is for the school admin only. */
export function createStaffAiSafetyRoutes(service: AiSafetyService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requirePermission('ai_controls:manage'));

  routes.get('/consents', async (c) => {
    return c.json(okResponse(await service.consentClasses(c.get('tenant')!, actorOf(c))), 200);
  });

  routes.get('/consents/:classId', async (c) => {
    const classId = uuid.parse(c.req.param('classId'));
    return c.json(okResponse(await service.consentStudents(c.get('tenant')!, actorOf(c), classId)), 200);
  });

  routes.put('/consents', async (c) => {
    const body = recordSchema.parse(await c.req.json());
    await service.recordConsent(c.get('tenant')!, actorOf(c), body);
    return c.json(okResponse({ saved: body.studentIds.length }), 200);
  });

  routes.get('/flags', async (c) => {
    const { show } = flagQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.listFlags(c.get('tenant')!, actorOf(c), show)), 200);
  });

  routes.put('/flags/:flagId/review', async (c) => {
    const flagId = uuid.parse(c.req.param('flagId'));
    const { note } = reviewSchema.parse(await c.req.json());
    await service.reviewFlag(c.get('tenant')!, actorOf(c), flagId, note);
    return c.json(okResponse({ id: flagId }), 200);
  });

  return routes;
}
