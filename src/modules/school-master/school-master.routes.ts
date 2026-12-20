import { hasAnyPermission } from '../../auth/roles.js';
import { STAFF_DOC_MANAGER_PERMS } from '../staff-documents/staff-documents.service.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { okResponse, toDto, toDtoList } from '../../lib/dto.js';
import {
  requireAnyPermission,
  requireImportantDelete,
  requirePermission,
  requireRoles,
  requireTenantSession,
} from '../../middleware/auth.js';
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
  staffDto,
  studentDto,
  subjectDto,
  extraRolesSchema,
  updateStaffPermissionsSchema,
  updateStudentSchema,
} from './school-master.schemas.js';
import type { SchoolMasterService } from './school-master.service.js';
import type { TeachersActor } from '../teachers/teaching-access.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const optionalUuidSchema = z.string().uuid().optional();

function viewerOf(c: Context<AppEnv>): TeachersActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

export function createSchoolMasterRoutes(service: SchoolMasterService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  // Every route requires an authenticated user bound strictly to the resolved school tenant
  routes.use('*', requireTenantSession());

  // --- Master School Dashboard (SCHOOL_ADMIN & SUB_ADMIN) ---

  routes.get('/school/dashboard', requirePermission('school:dashboard:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const summary = await service.getDashboard(tenant);
    return c.json(okResponse(summary), 200);
  });

  // Names students and teachers, so it needs more than the dashboard permission.
  routes.get(
    '/school/registers',
    requireAnyPermission('school:master:manage', 'school:academics:manage', 'school:students:manage'),
    async (c) => c.json(okResponse(await service.getTodayRegisters(c.get('tenant')!)), 200),
  );

  // --- Academic Years ---

  routes.get('/academics/years', async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listAcademicYears(tenant);
    return c.json(okResponse(toDtoList(academicYearDto, rows)), 200);
  });

  routes.post(
    '/academics/years',
    requireAnyPermission('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createAcademicYearSchema.parse(await c.req.json());
      const created = await service.createAcademicYear(tenant, body);
      return c.json(okResponse(toDto(academicYearDto, created)), 201);
    },
  );

  routes.delete(
    '/academics/years/:yearId',
    requireImportantDelete('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const yearId = uuidSchema.parse(c.req.param('yearId'));
      const result = await service.deleteAcademicYear(tenant, yearId);
      return c.json(okResponse(result), 200);
    },
  );

  // --- Classes & Sections ---

  routes.get('/academics/classes', async (c) => {
    const tenant = c.get('tenant')!;
    const academicYearId = optionalUuidSchema.parse(c.req.query('academicYearId'));
    const rows = await service.listClasses(tenant, academicYearId);
    return c.json(okResponse(toDtoList(classDto, rows)), 200);
  });

  routes.post(
    '/academics/classes',
    requireAnyPermission('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createClassSchema.parse(await c.req.json());
      const created = await service.createClass(tenant, body);
      return c.json(okResponse(toDto(classDto, created)), 201);
    },
  );

  routes.delete(
    '/academics/classes/:classId',
    requireImportantDelete('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const classId = uuidSchema.parse(c.req.param('classId'));
      const result = await service.deleteClass(tenant, classId);
      return c.json(okResponse(result), 200);
    },
  );

  routes.patch(
    '/academics/classes/:classId/class-teacher',
    requireAnyPermission('school:master:manage', 'school:academics:manage', 'school:teachers:manage'),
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

  routes.post(
    '/academics/subjects',
    requireAnyPermission('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createSubjectSchema.parse(await c.req.json());
      const created = await service.createSubject(tenant, body);
      return c.json(okResponse(toDto(subjectDto, created)), 201);
    },
  );

  routes.delete(
    '/academics/subjects/:subjectId',
    requireImportantDelete('school:master:manage', 'school:academics:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const subjectId = uuidSchema.parse(c.req.param('subjectId'));
      const result = await service.deleteSubject(tenant, subjectId);
      return c.json(okResponse(result), 200);
    },
  );

  routes.get('/academics/assignments', async (c) => {
    const tenant = c.get('tenant')!;
    const classId = optionalUuidSchema.parse(c.req.query('classId'));
    const staffId = optionalUuidSchema.parse(c.req.query('staffId'));
    const rows = await service.listSubjectAssignments(tenant, { classId, staffId });
    return c.json(okResponse(rows), 200);
  });

  routes.post(
    '/academics/assignments',
    requireAnyPermission('school:master:manage', 'school:academics:manage', 'school:teachers:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = assignSubjectTeacherSchema.parse(await c.req.json());
      const created = await service.assignSubjectTeacher(tenant, body);
      return c.json(okResponse(created), 201);
    },
  );

  routes.delete(
    '/academics/assignments/:assignmentId',
    requireImportantDelete('school:master:manage', 'school:academics:manage', 'school:teachers:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const assignmentId = uuidSchema.parse(c.req.param('assignmentId'));
      const result = await service.deleteSubjectAssignment(tenant, assignmentId);
      return c.json(okResponse(result), 200);
    },
  );

  // --- Live timetable (edited through /academics/timetable) ---

  routes.get('/academics/classes/:classId/timetable', async (c) => {
    const tenant = c.get('tenant')!;
    const classId = uuidSchema.parse(c.req.param('classId'));
    const slots = await service.getClassTimetable(tenant, classId);
    return c.json(okResponse(slots), 200);
  });

  // --- Staff Master ---

  routes.get('/staff', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const rows = await service.listStaff(tenant);
    const user = c.get('authUser')!;
    const staff = toDtoList(staffDto, rows);
    if (!hasAnyPermission(user.effectiveRoles, STAFF_DOC_MANAGER_PERMS, user.departmentPermissions)) {
      for (const member of staff) {
        delete member.documents;
        delete member.documentsCount;
        delete member.aadhaarMasked;
        delete member.panMasked;
      }
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json(okResponse(staff), 200);
  });

  routes.post(
    '/staff',
    requireAnyPermission('school:master:manage', 'school:teachers:manage', 'school:hr:manage', 'school:transport:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = createStaffSchema.parse(await c.req.json());
      const result = await service.createStaff(tenant, body, c.get('authUser')!);
      return c.json(
        okResponse({
          staff: toDto(staffDto, result.staff),
          ...(result.credential ? { credential: result.credential } : {}),
        }),
        201,
      );
    },
  );

  routes.patch('/staff/:staffId/permissions', requireRoles('SCHOOL_ADMIN'), async (c) => {
    const tenant = c.get('tenant')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const body = updateStaffPermissionsSchema.parse(await c.req.json());
    const updated = await service.updateStaffPermissions(tenant, staffId, body);
    return c.json(okResponse(toDto(staffDto, updated)), 200);
  });

  routes.get('/staff/:staffId/roles', requirePermission('staff:roles:manage'), async (c) => {
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const roles = await service.getStaffRoles(c.get('tenant')!, staffId, c.get('authUser')!.id);
    return c.json(okResponse(roles), 200);
  });

  routes.put('/staff/:staffId/roles', requirePermission('staff:roles:manage'), async (c) => {
    const user = c.get('authUser')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const { roles } = extraRolesSchema.parse(await c.req.json());
    await service.setExtraRoles(c.get('tenant')!, staffId, roles, {
      userId: user.id,
      role: user.role,
      effectiveRoles: user.effectiveRoles,
    });
    return c.json(okResponse({ saved: true }), 200);
  });

  routes.delete(
    '/staff/:staffId',
    requireImportantDelete('school:master:manage', 'school:teachers:manage', 'school:hr:manage', 'school:transport:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const staffId = uuidSchema.parse(c.req.param('staffId'));
      const result = await service.deleteStaff(tenant, staffId, {
        userId: user.id,
        role: user.role,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(result), 200);
    },
  );

  // --- Student Admissions & Master (Zero Fee Visibility) ---

  routes.get('/students', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const query = listStudentsQuerySchema.parse(c.req.query());
    const result = await service.listStudents(tenant, query, viewerOf(c));
    return c.json(
      okResponse(toDtoList(studentDto, result.items), { pagination: result.pagination }),
      200,
    );
  });

  routes.get('/students/:studentId', requirePermission('class:roster:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const studentId = uuidSchema.parse(c.req.param('studentId'));
    const student = await service.getStudentById(tenant, studentId, viewerOf(c));
    return c.json(okResponse(toDto(studentDto, student)), 200);
  });

  routes.post(
    '/students',
    requireAnyPermission('school:master:manage', 'school:students:manage'),
    async (c) => {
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
    },
  );

  routes.patch(
    '/students/:studentId',
    requireAnyPermission('school:master:manage', 'school:students:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const studentId = uuidSchema.parse(c.req.param('studentId'));
      const body = updateStudentSchema.parse(await c.req.json());
      const updated = await service.updateStudent(tenant, studentId, body);
      return c.json(okResponse(toDto(studentDto, updated)), 200);
    },
  );

  routes.delete(
    '/students/:studentId',
    requireImportantDelete('school:master:manage', 'school:students:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const studentId = uuidSchema.parse(c.req.param('studentId'));
      const result = await service.deleteStudent(tenant, studentId);
      return c.json(okResponse(result), 200);
    },
  );

  // --- School Announcements ---

  routes.get('/announcements', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const rows = await service.listAnnouncements(tenant, user.role, {
      userId: user.id,
      role: user.role,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDtoList(announcementDto, rows)), 200);
  });

  routes.post('/announcements', requirePermission('school:announcements:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createAnnouncementSchema.parse(await c.req.json());
    const created = await service.createAnnouncement(tenant, body, user.id);
    return c.json(okResponse(toDto(announcementDto, created)), 201);
  });

  routes.delete(
    '/announcements/:announcementId',
    requireImportantDelete('school:announcements:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const announcementId = uuidSchema.parse(c.req.param('announcementId'));
      const result = await service.deleteAnnouncement(tenant, announcementId);
      return c.json(okResponse(result), 200);
    },
  );

  return routes;
}
