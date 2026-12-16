import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { requireAnyPermission, requirePermission, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  bulkAttendanceSchema,
  bulkMarksEntrySchema,
  createBehaviorRatingSchema,
  createBroadcastSchema,
  createExamSchema,
  createSyllabusTopicSchema,
  getAttendanceQuerySchema,
  listDoubtsQuerySchema,
  resolveDoubtSchema,
  updateExamSchema,
  updatePtaAppointmentSchema,
  updateSyllabusTopicSchema,
} from './teachers.schemas.js';
import type { TeachersService } from './teachers.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const optionalUuidSchema = z.string().uuid().optional();

export function createTeachersRoutes(service: TeachersService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession());

  // =========================================================================
  // Tier 3A: Class Teacher Routes (Fees Strictly Hidden)
  // =========================================================================

  /**
   * POST /api/v1/teachers/attendance/bulk
   * Fast daily Present/Absent/Late/Excused bulk toggle.
   */
  routes.post('/attendance/bulk', requirePermission('attendance:mark'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = bulkAttendanceSchema.parse(await c.req.json());
    const summary = await service.markBulkAttendance(tenant, body, user.id);
    return c.json(okResponse(summary), 200);
  });

  routes.get('/attendance', requirePermission('attendance:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = getAttendanceQuerySchema.parse(c.req.query());
    const records = await service.getClassAttendance(tenant, query.classId, query.date);
    return c.json(okResponse(records), 200);
  });

  /**
   * POST/GET /api/v1/teachers/broadcasts
   * Structured parent notes (e.g. "Bring Science record note tomorrow").
   */
  routes.post('/broadcasts', requirePermission('parent_broadcast:send'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createBroadcastSchema.parse(await c.req.json());
    const created = await service.createParentBroadcast(tenant, body, user.id);
    return c.json(okResponse(created), 201);
  });

  routes.get('/broadcasts', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.query('classId'));
    const rows = await service.listClassBroadcasts(tenant, classId);
    return c.json(okResponse(rows), 200);
  });

  routes.delete(
    '/broadcasts/:broadcastId',
    requireAnyPermission('parent_broadcast:send', 'school:teachers:manage', 'school:master:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const broadcastId = uuidSchema.parse(c.req.param('broadcastId'));
      const result = await service.deleteParentBroadcast(tenant, broadcastId, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(result), 200);
    },
  );

  /**
   * POST/GET /api/v1/teachers/behavior
   * 5-star discipline, conduct, sports & extracurricular ratings.
   */
  routes.post('/behavior', requirePermission('behavior:rate'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createBehaviorRatingSchema.parse(await c.req.json());
    const created = await service.createBehaviorRating(tenant, body, user.id);
    return c.json(okResponse(created), 201);
  });

  routes.get('/behavior', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.query('studentId'));
    const rows = await service.listStudentBehaviorRatings(tenant, studentId);
    return c.json(okResponse(rows), 200);
  });

  routes.delete(
    '/behavior/:ratingId',
    requireAnyPermission('behavior:rate', 'school:teachers:manage', 'school:master:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const ratingId = uuidSchema.parse(c.req.param('ratingId'));
      const result = await service.deleteBehaviorRating(tenant, ratingId, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(result), 200);
    },
  );

  /**
   * GET/PATCH /api/v1/teachers/pta
   * Approve/reschedule 1-on-1 PTA appointments + meeting notes & follow-up logs.
   */
  routes.get('/pta', requirePermission('pta:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const status = c.req.query('status');
    const rows = await service.listPtaAppointments(tenant, { classId, status });
    return c.json(okResponse(rows), 200);
  });

  routes.patch('/pta/:appointmentId', requirePermission('pta:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const appointmentId = uuidSchema.parse(c.req.param('appointmentId'));
    const body = updatePtaAppointmentSchema.parse(await c.req.json());
    const updated = await service.updatePtaAppointment(tenant, appointmentId, body);
    return c.json(okResponse(updated), 200);
  });

  // =========================================================================
  // Tier 3B: Subject Teacher & Exam Coordinator Routes (Fees Strictly Hidden)
  // =========================================================================

  routes.post('/exams', requireAnyPermission('marks:enter', 'exams:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createExamSchema.parse(await c.req.json());
    const created = await service.createExam(tenant, body, user.id);
    return c.json(okResponse(created), 201);
  });

  routes.get('/exams', requireAnyPermission('marks:read', 'exams:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const subjectId = optionalUuidSchema.parse(c.req.query('subjectId'));
    const examType = c.req.query('examType');
    const rows = await service.listExams(tenant, { classId, subjectId, examType });
    return c.json(okResponse(rows), 200);
  });

  routes.get('/exams/timetable', async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const subjectId = optionalUuidSchema.parse(c.req.query('subjectId'));
    const examType = c.req.query('examType');
    const rows = await service.listExams(tenant, { classId, subjectId, examType });
    return c.json(okResponse(rows), 200);
  });

  routes.patch('/exams/:examId', requireAnyPermission('exams:manage', 'marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const body = updateExamSchema.parse(await c.req.json());
    const updated = await service.updateExam(tenant, examId, body);
    return c.json(okResponse(updated), 200);
  });

  routes.delete('/exams/:examId', requireAnyPermission('exams:manage', 'marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const result = await service.deleteExam(tenant, examId, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(result), 200);
  });

  /**
   * PUT /api/v1/teachers/exams/:examId/marks/bulk
   * Excel-style bulk marks entry with automatic Smart Student Bucketing (<40 / 40-89 / 90+).
   */
  routes.put('/exams/:examId/marks/bulk', requirePermission('marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const body = bulkMarksEntrySchema.parse(await c.req.json());
    const result = await service.enterBulkMarks(tenant, examId, body, user.id);
    return c.json(okResponse(result), 200);
  });

  /**
   * GET /api/v1/teachers/exams/:examId/bucketing
   * Instant Weak (<40) / Average (40-89) / High (90+) breakdown + exam stats.
   */
  routes.get('/exams/:examId/bucketing', requirePermission('bucketing:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const report = await service.getExamBucketing(tenant, examId);
    return c.json(okResponse(report), 200);
  });

  /**
   * GET/PATCH /api/v1/teachers/doubts
   * Subject Teacher Doubt Ticketing Queue (Pending vs Resolved).
   */
  routes.get('/doubts', requirePermission('doubts:resolve'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = listDoubtsQuerySchema.parse(c.req.query());
    const tickets = await service.listDoubtQueue(tenant, query);
    return c.json(okResponse(tickets), 200);
  });

  routes.patch('/doubts/:ticketId/resolve', requirePermission('doubts:resolve'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const ticketId = uuidSchema.parse(c.req.param('ticketId'));
    const body = resolveDoubtSchema.parse(await c.req.json());
    const updated = await service.resolveDoubtTicket(tenant, ticketId, body, user.id);
    return c.json(okResponse(updated), 200);
  });

  /**
   * GET/POST/PATCH /api/v1/teachers/syllabus
   * Portion / Syllabus Tracker (live completion percentage visible to Management).
   */
  routes.get('/syllabus', requirePermission('syllabus:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.query('classId'));
    const subjectId = uuidSchema.parse(c.req.query('subjectId'));
    const report = await service.getSyllabusProgress(tenant, classId, subjectId);
    return c.json(okResponse(report), 200);
  });

  routes.post('/syllabus', requirePermission('syllabus:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createSyllabusTopicSchema.parse(await c.req.json());
    const created = await service.createSyllabusTopic(tenant, body, user.id);
    return c.json(okResponse(created), 201);
  });

  routes.patch('/syllabus/:topicId', requirePermission('syllabus:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const topicId = uuidSchema.parse(c.req.param('topicId'));
    const body = updateSyllabusTopicSchema.parse(await c.req.json());
    const updated = await service.updateSyllabusTopic(tenant, topicId, body, user.id);
    return c.json(okResponse(updated), 200);
  });

  routes.delete(
    '/syllabus/:topicId',
    requireAnyPermission('syllabus:manage', 'school:academics:manage', 'school:master:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const topicId = uuidSchema.parse(c.req.param('topicId'));
      const result = await service.deleteSyllabusTopic(tenant, topicId, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(result), 200);
    },
  );

  return routes;
}
