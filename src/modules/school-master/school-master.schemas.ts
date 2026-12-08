import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const time24Regex = /^([01]\d|2[0-3]):[0-5]\d$/;

// --- Academic Years ---

export const createAcademicYearSchema = z.object({
  name: z.string().trim().min(4).max(32),
  startDate: z.string().regex(isoDateRegex, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(isoDateRegex, 'endDate must be YYYY-MM-DD'),
  isCurrent: z.boolean().default(false),
});

// --- Classes & Sections ---

export const createClassSchema = z.object({
  academicYearId: z.string().uuid(),
  gradeName: z.string().trim().min(1).max(20), // e.g. LKG, UKG, 1..12
  section: z.string().trim().min(1).max(10).toUpperCase(), // e.g. A, B, C
  displayOrder: z.number().int().min(0).max(100).default(0),
  capacity: z.number().int().min(1).max(200).default(40),
  classTeacherStaffId: z.string().uuid().nullable().optional(),
});

export const assignClassTeacherSchema = z.object({
  classTeacherStaffId: z.string().uuid().nullable(),
});

// --- Subjects & Assignments ---

export const createSubjectSchema = z.object({
  code: z.string().trim().min(2).max(24).toUpperCase(),
  name: z.string().trim().min(2).max(100),
  department: z.string().trim().max(80).nullable().optional(),
});

export const assignSubjectTeacherSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  staffId: z.string().uuid(),
});

// --- Timetable ---

export const timetableSlotInputSchema = z.object({
  subjectId: z.string().uuid(),
  staffId: z.string().uuid(),
  dayOfWeek: z.number().int().min(1).max(6), // 1=Mon .. 6=Sat
  periodNumber: z.number().int().min(1).max(12),
  startTime: z.string().regex(time24Regex, 'startTime must be HH:MM (24h)'),
  endTime: z.string().regex(time24Regex, 'endTime must be HH:MM (24h)'),
  roomNumber: z.string().trim().max(24).nullable().optional(),
});

export const replaceTimetableSchema = z.object({
  slots: z.array(timetableSlotInputSchema).max(72),
});

// --- Staff Master ---

export const staffRoleSchema = z.enum(['SCHOOL_ADMIN', 'CLASS_TEACHER', 'SUBJECT_TEACHER']);

export const createStaffSchema = z.object({
  employeeCode: z.string().trim().min(2).max(32),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().min(7).max(20).nullable().optional(),
  designation: z.string().trim().min(2).max(80),
  primaryRole: staffRoleSchema,
  secondaryRoles: z.array(staffRoleSchema).default([]),
  qualification: z.string().trim().max(120).nullable().optional(),
  dateOfJoining: z.string().regex(isoDateRegex).nullable().optional(),
  photoUrl: z.string().url().nullable().optional(),
  createLoginAccount: z.boolean().default(true),
  initialPassword: z.string().min(8).max(128).optional(),
});

// --- Student Admissions & Master ---

export const studentStatusSchema = z.enum(['active', 'graduated', 'transferred', 'inactive']);

export const createStudentSchema = z.object({
  admissionNumber: z.string().trim().min(2).max(40),
  rollNumber: z.string().trim().max(24).nullable().optional(),
  fullName: z.string().trim().min(2).max(120),
  dateOfBirth: z.string().regex(isoDateRegex).nullable().optional(),
  gender: z.enum(['male', 'female', 'other']).nullable().optional(),
  bloodGroup: z.string().trim().max(8).nullable().optional(),
  photoUrl: z.string().url().nullable().optional(),
  classId: z.string().uuid().nullable().optional(),
  parentName: z.string().trim().min(2).max(120),
  parentPhone: z.string().trim().min(7).max(20),
  parentEmail: z.string().trim().email().toLowerCase().nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  studentEmail: z.string().trim().email().toLowerCase().optional(),
  studentPassword: z.string().min(8).max(128).optional(),
  parentPassword: z.string().min(8).max(128).optional(),
  createStudentLogin: z.boolean().default(false),
  createParentLogin: z.boolean().default(false),
});

export const updateStudentSchema = z.object({
  rollNumber: z.string().trim().max(24).nullable().optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  bloodGroup: z.string().trim().max(8).nullable().optional(),
  photoUrl: z.string().url().nullable().optional(),
  classId: z.string().uuid().nullable().optional(),
  parentName: z.string().trim().min(2).max(120).optional(),
  parentPhone: z.string().trim().min(7).max(20).optional(),
  parentEmail: z.string().trim().email().toLowerCase().nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  status: studentStatusSchema.optional(),
});

export const listStudentsQuerySchema = z.object({
  classId: z.string().uuid().optional(),
  status: studentStatusSchema.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// --- Announcements ---

export const announcementCategorySchema = z.enum(['general', 'holiday', 'exam', 'event', 'urgent']);
export const announcementAudienceSchema = z.enum(['all', 'teachers', 'students', 'parents']);

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(5).max(5000),
  category: announcementCategorySchema.default('general'),
  targetAudience: announcementAudienceSchema.default('all'),
  targetClassId: z.string().uuid().nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
});

// --- Zero-Leak Output DTOs (strictly zero fee/credential fields) ---

export const academicYearDto = z.object({
  id: z.string().uuid(),
  name: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  isCurrent: z.boolean(),
});

export const classDto = z.object({
  id: z.string().uuid(),
  academicYearId: z.string().uuid(),
  gradeName: z.string(),
  section: z.string(),
  displayOrder: z.number().int(),
  capacity: z.number().int(),
  classTeacherStaffId: z.string().uuid().nullable(),
});

export const subjectDto = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  department: z.string().nullable(),
  isActive: z.boolean(),
});

export const staffDto = z.object({
  id: z.string().uuid(),
  employeeCode: z.string(),
  fullName: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  designation: z.string(),
  primaryRole: z.string(),
  qualification: z.string().nullable(),
  dateOfJoining: z.string().nullable(),
  photoUrl: z.string().nullable(),
  isActive: z.boolean(),
});

export const studentDto = z.object({
  id: z.string().uuid(),
  admissionNumber: z.string(),
  rollNumber: z.string().nullable(),
  fullName: z.string(),
  dateOfBirth: z.string().nullable(),
  gender: z.string().nullable(),
  bloodGroup: z.string().nullable(),
  photoUrl: z.string().nullable(),
  classId: z.string().uuid().nullable(),
  parentName: z.string(),
  parentPhone: z.string(),
  parentEmail: z.string().nullable(),
  address: z.string().nullable(),
  status: z.string(),
});

export const announcementDto = z.object({
  id: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  category: z.string(),
  targetAudience: z.string(),
  targetClassId: z.string().uuid().nullable(),
  publishedAt: z.string(),
  expiresAt: z.string().nullable(),
});

export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>;
export type CreateClassInput = z.infer<typeof createClassSchema>;
export type CreateSubjectInput = z.infer<typeof createSubjectSchema>;
export type AssignSubjectTeacherInput = z.infer<typeof assignSubjectTeacherSchema>;
export type ReplaceTimetableInput = z.infer<typeof replaceTimetableSchema>;
export type CreateStaffInput = z.infer<typeof createStaffSchema>;
export type CreateStudentInput = z.infer<typeof createStudentSchema>;
export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;
export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;
