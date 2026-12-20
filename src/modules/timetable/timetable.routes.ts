import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { requireAnyPermission, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  assignCoverSchema,
  autofillPreviewSchema,
  autofillSchema,
  bellScheduleSchema,
  cellSchema,
  classScheduleSchema,
  coverBoardQuerySchema,
  coverTargetSchema,
  moveLessonSchema,
  placeLessonSchema,
  roomSchema,
  weeklyPeriodsSchema,
} from './timetable.schemas.js';
import type { TimetableActor } from './timetable.access.js';
import type { TimetableService } from './timetable.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

function actorOf(c: Context<AppEnv>): TimetableActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

/** Mounted at /academics/timetable. */
export function createTimetableRoutes(service: TimetableService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession());
  const canEdit = requireAnyPermission('school:master:manage', 'timetable:manage');
  const canSetUp = requireAnyPermission('school:master:manage', 'school:academics:manage');

  routes.get('/setup', canEdit, async (c) => c.json(okResponse(await service.getSetup(c.get('tenant')!)), 200));

  routes.post('/schedules', canSetUp, async (c) => {
    const body = bellScheduleSchema.parse(await c.req.json());
    return c.json(okResponse(await service.createSchedule(c.get('tenant')!, body)), 201);
  });

  routes.put('/schedules/:scheduleId', canSetUp, async (c) => {
    const scheduleId = uuidSchema.parse(c.req.param('scheduleId'));
    const body = bellScheduleSchema.parse(await c.req.json());
    return c.json(okResponse(await service.updateSchedule(c.get('tenant')!, scheduleId, body)), 200);
  });

  routes.delete('/schedules/:scheduleId', canSetUp, async (c) => {
    const scheduleId = uuidSchema.parse(c.req.param('scheduleId'));
    return c.json(okResponse(await service.deleteSchedule(c.get('tenant')!, scheduleId)), 200);
  });

  routes.put('/classes/:classId/schedule', canSetUp, async (c) => {
    const classId = uuidSchema.parse(c.req.param('classId'));
    const { scheduleId } = classScheduleSchema.parse(await c.req.json());
    return c.json(okResponse(await service.setClassSchedule(c.get('tenant')!, classId, scheduleId)), 200);
  });

  routes.post('/rooms', canSetUp, async (c) => {
    const { name } = roomSchema.parse(await c.req.json());
    return c.json(okResponse(await service.createRoom(c.get('tenant')!, name)), 201);
  });

  routes.delete('/rooms/:roomId', canSetUp, async (c) => {
    const roomId = uuidSchema.parse(c.req.param('roomId'));
    return c.json(okResponse(await service.deleteRoom(c.get('tenant')!, roomId)), 200);
  });

  routes.patch('/assignments/:assignmentId', canSetUp, async (c) => {
    const assignmentId = uuidSchema.parse(c.req.param('assignmentId'));
    const { weeklyPeriods } = weeklyPeriodsSchema.parse(await c.req.json());
    return c.json(okResponse(await service.setWeeklyPeriods(c.get('tenant')!, assignmentId, weeklyPeriods)), 200);
  });

  // --- Draft: class teachers edit their own class, only the admin or coordinator publishes ---

  routes.get('/draft', canEdit, async (c) => c.json(okResponse(await service.getDraftStatus(c.get('tenant')!)), 200));

  routes.post('/draft/publish', canSetUp, async (c) => {
    await service.publishDraft(c.get('tenant')!);
    return c.json(okResponse({ published: true }), 200);
  });

  routes.delete('/draft', canSetUp, async (c) => {
    await service.discardDraft(c.get('tenant')!);
    return c.json(okResponse({ discarded: true }), 200);
  });

  // Only for the admin or coordinator: filling one class takes teachers' time from the others.
  routes.post('/autofill/preview', canSetUp, async (c) => {
    const { classId } = autofillPreviewSchema.parse(await c.req.json());
    return c.json(okResponse(await service.previewAutofill(c.get('tenant')!, classId)), 200);
  });

  routes.post('/autofill', canSetUp, async (c) => {
    const { lessons } = autofillSchema.parse(await c.req.json());
    await service.applyAutofill(c.get('tenant')!, lessons, actorOf(c));
    return c.json(okResponse({ added: lessons.length }), 200);
  });

  routes.get('/classes/:classId', canEdit, async (c) => {
    const classId = uuidSchema.parse(c.req.param('classId'));
    return c.json(okResponse(await service.getBoard(c.get('tenant')!, classId)), 200);
  });

  routes.put('/classes/:classId/days/:day/periods/:period', canEdit, async (c) => {
    const classId = uuidSchema.parse(c.req.param('classId'));
    const cell = cellSchema.parse(c.req.param());
    const body = placeLessonSchema.parse(await c.req.json());
    await service.placeLesson(c.get('tenant')!, classId, cell, body, actorOf(c));
    return c.json(okResponse({ saved: true }), 200);
  });

  routes.delete('/classes/:classId/days/:day/periods/:period', canEdit, async (c) => {
    const classId = uuidSchema.parse(c.req.param('classId'));
    await service.removeLesson(c.get('tenant')!, classId, cellSchema.parse(c.req.param()), actorOf(c));
    return c.json(okResponse({ deleted: true }), 200);
  });

  routes.post('/classes/:classId/move', canEdit, async (c) => {
    const classId = uuidSchema.parse(c.req.param('classId'));
    const { from, to } = moveLessonSchema.parse(await c.req.json());
    await service.moveLesson(c.get('tenant')!, classId, from, to, actorOf(c));
    return c.json(okResponse({ saved: true }), 200);
  });

  // --- Covers: another teacher takes a lesson while its own teacher is away ---

  routes.get('/covers', canSetUp, async (c) => {
    const { date } = coverBoardQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.getCoverBoard(c.get('tenant')!, date)), 200);
  });

  routes.put('/covers', canSetUp, async (c) => {
    const { staffId, ...target } = assignCoverSchema.parse(await c.req.json());
    await service.assignCover(c.get('tenant')!, target, staffId, actorOf(c));
    return c.json(okResponse({ saved: true }), 200);
  });

  routes.delete('/covers', canSetUp, async (c) => {
    await service.removeCover(c.get('tenant')!, coverTargetSchema.parse(c.req.query()));
    return c.json(okResponse({ deleted: true }), 200);
  });

  return routes;
}
