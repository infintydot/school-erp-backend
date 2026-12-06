import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse, toDto, toDtoList } from '../../lib/dto.js';
import { requirePermission, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  academicYearDto,
  announcementDto,
  assignClassTeacherSchema,
  assignSubjectTeacherSchema,
  classDto,
  createAcademicYearSchema,
  createAnnouncementSchema,
  createClassSchema,
  createStaffSchema,
  createStudentSchema,
  createSubjectSchema,
  listStudentsQuerySchema,
  replaceTimetableSchema,
  staffDto,
  studentDto,
  subjectDto,
  updateStudentSchema,
} from './school-master.schemas.js';
import type { SchoolMasterService } from './school-master.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const optionalUuidSchema = z.string().uuid().optional();

export function createSchoolMasterRoutes(service: SchoolMasterService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  // Every route requires an authenticated user bound strictly to the resolved school tenant
  routes.use('*', requireTenantSession());

  // --- Master School Dashboard (SCHOOL_ADMIN only) ---

  routes.get('/school/dashboard', requirePermission('school:dashboard:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const summary = await service.getDashboard(tenant);
    return c.json(okResponse(summary), 200);
  });

  // --- Academic Years ---

  routes.get('/academics/years', async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listAcademicYears(tenant);
    return c.json(okResponse(toDtoList(academicYearDto, rows)), 200);
  });

  routes.post('/academics/years', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createAcademicYearSchema.parse(await c.req.json());
    const created = await service.createAcademicYear(tenant, body);
    return c.json(okResponse(toDto(academicYearDto, created)), 201);
  });

  // --- Classes & Sections ---

  routes.get('/academics/classes', async (c) => {
    const tenant = c.get('tenant')!;
    const academicYearId = optionalUuidSchema.parse(c.req.query('academicYearId'));
    const rows = await service.listClasses(tenant, academicYearId);
    return c.json(okResponse(toDtoList(classDto, rows)), 200);
  });

  routes.post('/academics/classes', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createClassSchema.parse(await c.req.json());
    const created = await service.createClass(tenant, body);
    return c.json(okResponse(toDto(classDto, created)), 201);
  });

  routes.patch(
    '/academics/classes/:classId/class-teacher',
    requirePermission('school:master:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const classId = uuidSchema.parse(c.req.param('classId'));
      const body = assignClassTeacherSchema.parse(await c.req.json());
      const updated = await service.assignClassTeacher(tenant, classId, body.classTeacherStaffId);
      return c.json(okResponse(toDto(classDto, updated)), 200);
    },
  );

  // --- Subjects & Subject-Teacher Mapping ---

  routes.get('/academics/subjects', async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listSubjects(tenant);
    return c.json(okResponse(toDtoList(subjectDto, rows)), 200);
  });

  routes.post('/academics/subjects', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createSubjectSchema.parse(await c.req.json());
    const created = await service.createSubject(tenant, body);
    return c.json(okResponse(toDto(subjectDto, created)), 201);
  });

  routes.get('/academics/assignments', async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const staffId = optionalUuidSchema.parse(c.req.query('staffId'));
    const rows = await service.listSubjectAssignments(tenant, { classId, staffId });
    return c.json(okResponse(rows), 200);
  });

  routes.post('/academics/assignments', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = assignSubjectTeacherSchema.parse(await c.req.json());
    const created = await service.assignSubjectTeacher(tenant, body);
    return c.json(okResponse(created), 201);
  });

  // --- Timetables ---

  routes.get('/academics/classes/:classId/timetable', async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.param('classId'));
    const slots = await service.getClassTimetable(tenant, classId);
    return c.json(okResponse(slots), 200);
  });

  routes.put(
    '/academics/classes/:classId/timetable',
    requirePermission('school:master:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const classId = uuidSchema.parse(c.req.param('classId'));
      const body = replaceTimetableSchema.parse(await c.req.json());
      const slots = await service.replaceClassTimetable(tenant, classId, body);
      return c.json(okResponse(slots), 200);
    },
  );

  // --- Staff Master ---

  routes.get('/staff', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listStaff(tenant);
    return c.json(okResponse(toDtoList(staffDto, rows)), 200);
  });

  routes.post('/staff', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createStaffSchema.parse(await c.req.json());
    const result = await service.createStaff(tenant, body);
    return c.json(
      okResponse({
        staff: toDto(staffDto, result.staff),
        ...(result.credential ? { credential: result.credential } : {}),
      }),
      201,
    );
  });

  // --- Student Admissions & Master (Zero Fee Visibility) ---

  routes.get('/students', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = listStudentsQuerySchema.parse(c.req.query());
    const result = await service.listStudents(tenant, query);
    return c.json(
      okResponse(toDtoList(studentDto, result.items), { pagination: result.pagination }),
      200,
    );
  });

  routes.get('/students/:studentId', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const student = await service.getStudentById(tenant, studentId);
    return c.json(okResponse(toDto(studentDto, student)), 200);
  });

  routes.post('/students', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createStudentSchema.parse(await c.req.json());
    const result = await service.createStudent(tenant, body);
    return c.json(
      okResponse({
        student: toDto(studentDto, result.student),
        credentials: result.credentials,
      }),
      201,
    );
  });

  routes.patch('/students/:studentId', requirePermission('school:master:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const body = updateStudentSchema.parse(await c.req.json());
    const updated = await service.updateStudent(tenant, studentId, body);
    return c.json(okResponse(toDto(studentDto, updated)), 200);
  });

  // --- School Announcements ---

  routes.get('/announcements', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const rows = await service.listAnnouncements(tenant, user.role);
    return c.json(okResponse(toDtoList(announcementDto, rows)), 200);
  });

  routes.post('/announcements', requirePermission('school:announcements:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createAnnouncementSchema.parse(await c.req.json());
    const created = await service.createAnnouncement(tenant, body, user.id);
    return c.json(okResponse(toDto(announcementDto, created)), 201);
  });

  return routes;
}
