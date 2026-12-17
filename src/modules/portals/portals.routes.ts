import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { requireRoles, requireTenantSession } from '../../middleware/auth.js';
import { requireTenantFeature } from '../../middleware/tenant-resolver.js';
import type { AppEnv } from '../../types/hono.js';
import {
  awardBadgeSchema,
  bookPtaSchema,
  createDoubtTicketSchema,
  librarySearchQuerySchema,
} from './portals.schemas.js';
import type { PortalsService } from './portals.service.js';
import { goalTargetSchema } from '../goals/goals.schemas.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

/**
 * Tier 3C: Student Portal Routes (`/api/v1/student/*`)
 */
export function createStudentPortalRoutes(service: PortalsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession(), requireRoles('STUDENT'));

  routes.get('/dashboard', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const data = await service.getStudentDashboard(tenant, user.id);
    return c.json(okResponse(data), 200);
  });

  routes.get('/progress', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const progress = await service.getStudentProgress(tenant, user.id);
    return c.json(okResponse(progress), 200);
  });

  routes.get('/goals', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const goals = await service.getStudentGoals(tenant, user.id);
    return c.json(okResponse(goals), 200);
  });

  routes.put('/goals/:subjectId', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const subjectId = uuidSchema.parse(c.req.param('subjectId'));
    const body = goalTargetSchema.parse(await c.req.json());
    const result = await service.setStudentGoal(tenant, user.id, subjectId, body.targetPercentage);
    return c.json(okResponse(result), 200);
  });

  routes.delete('/goals/:subjectId', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const subjectId = uuidSchema.parse(c.req.param('subjectId'));
    const goals = await service.deleteStudentGoal(tenant, user.id, subjectId);
    return c.json(okResponse(goals), 200);
  });

  routes.post('/doubts', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createDoubtTicketSchema.parse(await c.req.json());
    const ticket = await service.createStudentDoubt(tenant, user.id, body);
    return c.json(okResponse(ticket), 201);
  });

  routes.get('/doubts', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const tickets = await service.listStudentDoubts(tenant, user.id);
    return c.json(okResponse(tickets), 200);
  });

  routes.get('/badges', requireTenantFeature('gamification'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const data = await service.getStudentGamification(tenant, user.id);
    return c.json(okResponse(data), 200);
  });

  routes.get('/library', requireTenantFeature('digital_library'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const query = librarySearchQuerySchema.parse(c.req.query());
    const data = await service.getStudentLibrary(tenant, user.id, query);
    return c.json(okResponse(data), 200);
  });

  routes.get('/ai-notes', requireTenantFeature('ai_smart_notes'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const notes = await service.getStudentAiNotes(tenant, user.id);
    return c.json(okResponse(notes), 200);
  });

  return routes;
}

/**
 * Tier 3D: Parent Portal Routes (`/api/v1/parent/*`)
 * Strict ownership check enforced in service on every `:studentId` route.
 */
export function createParentPortalRoutes(service: PortalsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession(), requireRoles('PARENT'));

  routes.get('/children', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const children = await service.listParentChildren(tenant, user.id);
    return c.json(okResponse(children), 200);
  });

  routes.get('/children/:studentId/overview', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const overview = await service.getChildOverview(tenant, user.id, studentId);
    return c.json(okResponse(overview), 200);
  });

  routes.get('/children/:studentId/progress', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const progress = await service.getChildProgress(tenant, user.id, studentId);
    return c.json(okResponse(progress), 200);
  });

  routes.get('/children/:studentId/goals', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const goals = await service.getChildGoals(tenant, user.id, studentId);
    return c.json(okResponse(goals), 200);
  });

  routes.get('/children/:studentId/attendance-activity', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const report = await service.getChildAttendanceAndActivity(tenant, user.id, studentId);
    return c.json(okResponse(report), 200);
  });

  routes.get('/children/:studentId/notes-alerts', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const data = await service.getChildNotesAndAlerts(tenant, user.id, studentId);
    return c.json(okResponse(data), 200);
  });

  routes.get('/children/:studentId/pta', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const appointments = await service.listChildPta(tenant, user.id, studentId);
    return c.json(okResponse(appointments), 200);
  });

  routes.post('/children/:studentId/pta', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const body = bookPtaSchema.parse(await c.req.json());
    const appointment = await service.bookChildPta(tenant, user.id, studentId, body);
    return c.json(okResponse(appointment), 201);
  });

  return routes;
}

/**
 * Teacher/Admin endpoints that feed Gamification Badges into the Student Portal.
 */
export function createTeacherPortalFeederRoutes(service: PortalsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use(
    '*',
    requireTenantSession(),
    requireRoles('SCHOOL_ADMIN', 'SUB_ADMIN', 'ACADEMIC_COORDINATOR', 'CLASS_TEACHER', 'SUBJECT_TEACHER'),
  );

  routes.post('/badges', requireTenantFeature('gamification'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = awardBadgeSchema.parse(await c.req.json());
    const badge = await service.awardBadge(tenant, body, user.id);
    return c.json(okResponse(badge), 201);
  });

  return routes;
}
