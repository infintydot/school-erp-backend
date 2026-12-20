import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { requireAnyPermission, requirePermission, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  attendanceSheetQuerySchema,
  bulkAttendanceSchema,
  bulkMarksEntrySchema,
  classAnalyticsQuerySchema,
  createBehaviorRatingSchema,
  createBroadcastSchema,
  createExamSchema,
  createSyllabusTopicSchema,
  getAttendanceQuerySchema,
  listDoubtsQuerySchema,
  publishMarksSchema,
  resolveDoubtSchema,
  setExamSectionsSchema,
  updateExamSchema,
  updatePtaAppointmentSchema,
  updateSyllabusTopicSchema,
} from './teachers.schemas.js';
import type { TeachersService } from './teachers.service.js';
import type { TeachersActor } from './teaching-access.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const optionalUuidSchema = z.string().uuid().optional();

function actorOf(c: Context<AppEnv>): TeachersActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

export function createTeachersRoutes(service: TeachersService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession());

  // =========================================================================
  // Tier 3A: Class Teacher Routes (Fees Strictly Hidden)
  // =========================================================================

  /**
   * POST /api/v1/teachers/attendance/bulk
   * Fast daily Present/Absent/Late/Excused bulk toggle. The first-period teacher marks it;
   * the class teacher can stand in.
   */
  routes.post('/attendance/bulk', requirePermission('attendance:mark'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = bulkAttendanceSchema.parse(await c.req.json());
    const summary = await service.markBulkAttendance(tenant, body, actorOf(c));
    return c.json(okResponse(summary), 200);
  });

  routes.get('/attendance/sheet', requirePermission('attendance:mark'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = attendanceSheetQuerySchema.parse(c.req.query());
    return c.json(okResponse(await service.getAttendanceSheet(tenant, query.classId, query.date, actorOf(c))), 200);
  });

  /** GET /api/v1/teachers/my-classes: the caller's own classes and today's periods. */
  routes.get('/my-classes', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    return c.json(okResponse(await service.getTeachingDay(tenant, actorOf(c))), 200);
  });

  routes.get('/my-classes/:classId/subjects/:subjectId', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.param('classId'));
    const subjectId = uuidSchema.parse(c.req.param('subjectId'));
    return c.json(okResponse(await service.getTeachingRoster(tenant, classId, subjectId, actorOf(c))), 200);
  });

  // Students and parents also hold attendance:read, for their own records in the portals.
  // The roster permission keeps this whole-class register to staff.
  routes.get('/attendance', requirePermission('attendance:read'), requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = getAttendanceQuerySchema.parse(c.req.query());
    const records = await service.getClassAttendance(tenant, query.classId, query.date, actorOf(c));
    return c.json(okResponse(records), 200);
  });

  /**
   * POST/GET /api/v1/teachers/broadcasts
   * Structured parent notes (e.g. "Bring Science record note tomorrow").
   */
  routes.post('/broadcasts', requirePermission('parent_broadcast:send'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createBroadcastSchema.parse(await c.req.json());
    const created = await service.createParentBroadcast(tenant, body, actorOf(c));
    return c.json(okResponse(created), 201);
  });

  routes.get('/broadcasts', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.query('classId'));
    const rows = await service.listClassBroadcasts(tenant, classId, actorOf(c));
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
    const body = createBehaviorRatingSchema.parse(await c.req.json());
    const created = await service.createBehaviorRating(tenant, body, actorOf(c));
    return c.json(okResponse(created), 201);
  });

  routes.get('/behavior', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.query('studentId'));
    const rows = await service.listStudentBehaviorRatings(tenant, studentId, actorOf(c));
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
    const rows = await service.listPtaAppointments(tenant, { classId, status }, actorOf(c));
    return c.json(okResponse(rows), 200);
  });

  routes.patch('/pta/:appointmentId', requirePermission('pta:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const appointmentId = uuidSchema.parse(c.req.param('appointmentId'));
    const body = updatePtaAppointmentSchema.parse(await c.req.json());
    const updated = await service.updatePtaAppointment(tenant, appointmentId, body, actorOf(c));
    return c.json(okResponse(updated), 200);
  });

  // =========================================================================
  // Tier 3B: Subject Teacher & Exam Coordinator Routes (Fees Strictly Hidden)
  // =========================================================================

  routes.post('/exams', requireAnyPermission('marks:enter', 'exams:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createExamSchema.parse(await c.req.json());
    const created = await service.createExam(tenant, body, actorOf(c));
    return c.json(okResponse(created), 201);
  });

  routes.get('/exams', requireAnyPermission('marks:read', 'exams:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const subjectId = optionalUuidSchema.parse(c.req.query('subjectId'));
    const examType = c.req.query('examType');
    const rows = await service.listExams(tenant, { classId, subjectId, examType }, actorOf(c));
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
    const updated = await service.updateExam(tenant, examId, body, actorOf(c));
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
   * GET /api/v1/teachers/analytics/class?classId=&subjectId=
   * Class-wide results for one subject: buckets, averages and section strengths per exam.
   */
  routes.get('/analytics/class', requirePermission('bucketing:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = classAnalyticsQuerySchema.parse(c.req.query());
    const analytics = await service.getClassAnalytics(tenant, query, actorOf(c));
    return c.json(okResponse(analytics), 200);
  });

  /**
   * GET /api/v1/teachers/students/:studentId/progress
   * One student's marks for a class this teacher teaches, drafts included.
   */
  routes.get('/students/:studentId/progress', requirePermission('bucketing:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const progress = await service.getStudentProgressForStaff(tenant, studentId, actorOf(c));
    return c.json(okResponse(progress), 200);
  });

  /**
   * GET /api/v1/teachers/students/:studentId/attendance
   * One student's attendance, for a class this teacher teaches.
   */
  routes.get('/students/:studentId/attendance', requirePermission('bucketing:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const summary = await service.getStudentAttendanceForStaff(tenant, studentId, actorOf(c));
    return c.json(okResponse(summary), 200);
  });

  /**
   * PUT /api/v1/teachers/exams/:examId/sections
   * Question-pattern split, e.g. 1-Mark x 10, 2-Mark x 10, 5-Mark x 4.
   */
  routes.put('/exams/:examId/sections', requirePermission('marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const body = setExamSectionsSchema.parse(await c.req.json());
    const sections = await service.setExamSections(tenant, examId, body, actorOf(c));
    return c.json(okResponse(sections), 200);
  });

  /**
   * GET /api/v1/teachers/exams/:examId/marks
   * Entry grid: the exam's sections, its class list and any saved marks.
   */
  routes.get('/exams/:examId/marks', requirePermission('marks:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const sheet = await service.getExamMarksSheet(tenant, examId, actorOf(c));
    return c.json(okResponse(sheet), 200);
  });

  /**
   * POST/DELETE /api/v1/teachers/exams/:examId/marks/publish
   * Show the marks to students and parents, or take them back to draft.
   */
  routes.post('/exams/:examId/marks/publish', requirePermission('marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const body = publishMarksSchema.parse(await c.req.json());
    const result = await service.publishExamMarks(tenant, examId, body, actorOf(c));
    return c.json(okResponse(result), 200);
  });

  routes.delete('/exams/:examId/marks/publish', requirePermission('marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const result = await service.unpublishExamMarks(tenant, examId, actorOf(c));
    return c.json(okResponse(result), 200);
  });

  /**
   * PUT /api/v1/teachers/exams/:examId/marks/bulk
   * Excel-style bulk marks entry, per section when the exam has sections. A draft until published.
   */
  routes.put('/exams/:examId/marks/bulk', requirePermission('marks:enter'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const body = bulkMarksEntrySchema.parse(await c.req.json());
    const result = await service.enterBulkMarks(tenant, examId, body, actorOf(c));
    return c.json(okResponse(result), 200);
  });

  /**
   * GET /api/v1/teachers/exams/:examId/bucketing
   * Weak / Average / Good / High breakdown + exam stats (score bands: bucketing.ts).
   */
  routes.get('/exams/:examId/bucketing', requirePermission('bucketing:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const examId = uuidSchema.parse(c.req.param('examId'));
    const report = await service.getExamBucketing(tenant, examId, actorOf(c));
    return c.json(okResponse(report), 200);
  });

  /**
   * GET/PATCH /api/v1/teachers/doubts
   * Subject Teacher Doubt Ticketing Queue (Pending vs Resolved).
   */
  routes.get('/doubts', requirePermission('doubts:resolve'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = listDoubtsQuerySchema.parse(c.req.query());
    const tickets = await service.listDoubtQueue(tenant, query, actorOf(c));
    return c.json(okResponse(tickets), 200);
  });

  routes.patch('/doubts/:ticketId/resolve', requirePermission('doubts:resolve'), async (c) => {
    const tenant = c.get('tenant')!;
    const ticketId = uuidSchema.parse(c.req.param('ticketId'));
    const body = resolveDoubtSchema.parse(await c.req.json());
    const updated = await service.resolveDoubtTicket(tenant, ticketId, body, actorOf(c));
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
