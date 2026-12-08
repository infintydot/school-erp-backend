import { z } from 'zod';
import {
  createStaffSchema,
  createStudentSchema,
  staffRoleSchema,
} from '../school-master/school-master.schemas.js';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const inviteTargetTypeSchema = z.enum(['staff', 'student']);
export const requestStatusSchema = z.enum(['pending', 'approved', 'rejected']);

// --- Invites ---

export const createInviteSchema = z.object({
  targetType: inviteTargetTypeSchema,
  label: z.string().trim().min(2).max(120),
  classId: z.string().uuid().nullable().optional(),
  defaultRole: staffRoleSchema.nullable().optional(),
  maxUses: z.number().int().min(1).max(2000).nullable().optional(),
  expiresInDays: z.number().int().min(1).max(90).default(14),
});

// --- Public Self-Registration Payloads ---

export const staffSelfRegisterSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().min(7).max(20).nullable().optional(),
  employeeCode: z.string().trim().min(2).max(32).optional(),
  designation: z.string().trim().min(2).max(80).default('Teacher'),
  qualification: z.string().trim().max(120).nullable().optional(),
  teachingSubject: z.string().trim().max(80).nullable().optional(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const studentSelfRegisterSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  admissionNumber: z.string().trim().min(2).max(40).optional(),
  rollNumber: z.string().trim().max(24).nullable().optional(),
  dateOfBirth: z.string().regex(isoDateRegex, 'dateOfBirth must be YYYY-MM-DD').nullable().optional(),
  gender: z.enum(['male', 'female', 'other']).nullable().optional(),
  bloodGroup: z.string().trim().max(8).nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  parentName: z.string().trim().min(2).max(120),
  parentPhone: z.string().trim().min(7).max(20),
  parentEmail: z.string().trim().email().toLowerCase(),
  parentPassword: z.string().min(8, 'Parent password must be at least 8 characters').max(128),
  studentEmail: z.string().trim().email().toLowerCase().optional(),
  studentPassword: z.string().min(8, 'Student password must be at least 8 characters').max(128).optional(),
}).refine(
  (d) => !d.studentEmail || Boolean(d.studentPassword),
  { message: 'Provide a student password when setting a student login email', path: ['studentPassword'] },
);

// --- Review / Approval ---

export const listRequestsQuerySchema = z.object({
  targetType: inviteTargetTypeSchema.optional(),
  status: requestStatusSchema.optional(),
  classId: z.string().uuid().optional(),
});

export const reviewOnboardingRequestSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  rejectionReason: z.string().trim().max(300).optional(),
  // Optional admin overrides on approval
  primaryRole: staffRoleSchema.optional(),
  secondaryRoles: z.array(staffRoleSchema).optional(),
  employeeCode: z.string().trim().min(2).max(32).optional(),
  classId: z.string().uuid().nullable().optional(),
  admissionNumber: z.string().trim().min(2).max(40).optional(),
  rollNumber: z.string().trim().max(24).nullable().optional(),
});

export const bulkApproveRequestsSchema = z.object({
  requestIds: z.array(z.string().uuid()).min(1).max(100),
});

// --- CSV Bulk Import ---

export const bulkStaffImportSchema = z.object({
  rows: z.array(createStaffSchema).min(1).max(200),
});

export const bulkStudentImportRowSchema = createStudentSchema.extend({
  className: z.string().trim().max(40).optional(), // e.g. "10-A" or "Grade 10-A" auto-resolved to classId
});

export const bulkStudentsImportSchema = z.object({
  rows: z.array(bulkStudentImportRowSchema).min(1).max(300),
});

// --- Zero-Leak Output DTOs ---

export const publicInviteInfoDto = z.object({
  code: z.string(),
  targetType: inviteTargetTypeSchema,
  label: z.string(),
  schoolName: z.string(),
  schoolSlug: z.string(),
  classId: z.string().uuid().nullable(),
  className: z.string().nullable(),
  defaultRole: z.string().nullable(),
  expiresAt: z.string().nullable(),
});

export const onboardingInviteDto = z.object({
  id: z.string().uuid(),
  code: z.string(),
  targetType: inviteTargetTypeSchema,
  label: z.string(),
  classId: z.string().uuid().nullable(),
  className: z.string().nullable(),
  defaultRole: z.string().nullable(),
  maxUses: z.number().int().nullable(),
  usedCount: z.number().int(),
  expiresAt: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
});

export const onboardingRequestDto = z.object({
  id: z.string().uuid(),
  inviteId: z.string().uuid().nullable(),
  targetType: inviteTargetTypeSchema,
  classId: z.string().uuid().nullable(),
  className: z.string().nullable(),
  status: requestStatusSchema,
  applicantName: z.string(),
  applicantEmail: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  rejectionReason: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type CreateInviteInput = z.infer<typeof createInviteSchema>;
export type StaffSelfRegisterInput = z.infer<typeof staffSelfRegisterSchema>;
export type StudentSelfRegisterInput = z.infer<typeof studentSelfRegisterSchema>;
export type ListRequestsQuery = z.infer<typeof listRequestsQuerySchema>;
export type ReviewOnboardingRequestInput = z.infer<typeof reviewOnboardingRequestSchema>;
export type BulkApproveRequestsInput = z.infer<typeof bulkApproveRequestsSchema>;
export type BulkStaffImportInput = z.infer<typeof bulkStaffImportSchema>;
export type BulkStudentsImportInput = z.infer<typeof bulkStudentsImportSchema>;
