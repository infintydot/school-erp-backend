import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const time24Regex = /^([01]\d|2[0-3]):[0-5]\d$/;

// --- Tier 3A: Class Teacher Schemas ---

export const attendanceStatusSchema = z.enum(['present', 'absent', 'late', 'excused']);

export const bulkAttendanceSchema = z.object({
  classId: z.string().uuid(),
  attendanceDate: z.string().regex(isoDateRegex, 'attendanceDate must be YYYY-MM-DD'),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        status: attendanceStatusSchema,
        remarks: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const getAttendanceQuerySchema = z.object({
  classId: z.string().uuid(),
  date: z.string().regex(isoDateRegex, 'date must be YYYY-MM-DD'),
});

export const createBroadcastSchema = z.object({
  classId: z.string().uuid(),
  title: z.string().trim().min(3).max(160),
  message: z.string().trim().min(3).max(2000),
  dueDate: z.string().regex(isoDateRegex).nullable().optional(),
});

export const behaviorCategorySchema = z.enum([
  'discipline',
  'conduct',
  'sports',
  'extracurricular',
  'participation',
]);

export const createBehaviorRatingSchema = z.object({
  studentId: z.string().uuid(),
  classId: z.string().uuid(),
  category: behaviorCategorySchema,
  rating: z.number().int().min(1).max(5),
  notes: z.string().trim().max(500).nullable().optional(),
  ratedOn: z.string().regex(isoDateRegex, 'ratedOn must be YYYY-MM-DD'),
});

export const ptaStatusSchema = z.enum([
  'requested',
  'approved',
  'rescheduled',
  'completed',
  'cancelled',
]);

export const updatePtaAppointmentSchema = z.object({
  status: z.enum(['approved', 'rescheduled', 'completed', 'cancelled']),
  scheduledStart: z.coerce.date().optional(),
  scheduledEnd: z.coerce.date().optional(),
  meetingNotes: z.string().trim().max(2000).nullable().optional(),
  followUpAction: z.string().trim().max(500).nullable().optional(),
});

// --- Tier 3B: Subject Teacher Schemas ---

export const examTypeSchema = z.enum(['daily', 'monthly', 'quarterly', 'half_yearly', 'annual']);

export const createExamSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  title: z.string().trim().min(2).max(160),
  examType: examTypeSchema,
  examDate: z.string().regex(isoDateRegex, 'examDate must be YYYY-MM-DD'),
  startTime: z.string().regex(time24Regex, 'startTime must be HH:MM').nullable().optional(),
  endTime: z.string().regex(time24Regex, 'endTime must be HH:MM').nullable().optional(),
  roomNumber: z.string().trim().max(40).nullable().optional(),
  invigilatorStaffId: z.string().uuid().nullable().optional(),
  instructions: z.string().trim().max(500).nullable().optional(),
  maxMarks: z.number().positive().max(1000).default(100),
  chapterTopic: z.string().trim().max(200).nullable().optional(),
});

export const updateExamSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  examType: examTypeSchema.optional(),
  examDate: z.string().regex(isoDateRegex, 'examDate must be YYYY-MM-DD').optional(),
  startTime: z.string().regex(time24Regex, 'startTime must be HH:MM').nullable().optional(),
  endTime: z.string().regex(time24Regex, 'endTime must be HH:MM').nullable().optional(),
  roomNumber: z.string().trim().max(40).nullable().optional(),
  invigilatorStaffId: z.string().uuid().nullable().optional(),
  instructions: z.string().trim().max(500).nullable().optional(),
  maxMarks: z.number().positive().max(1000).optional(),
  chapterTopic: z.string().trim().max(200).nullable().optional(),
});

export const bulkMarksEntrySchema = z.object({
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        marksObtained: z.number().min(0),
        isAbsent: z.boolean().default(false),
        remarks: z.string().trim().max(300).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const listDoubtsQuerySchema = z.object({
  subjectId: z.string().uuid().optional(),
  classId: z.string().uuid().optional(),
  status: z.enum(['pending', 'resolved']).optional(),
});

export const resolveDoubtSchema = z.object({
  answer: z.string().trim().min(5).max(4000),
});

export const syllabusStatusSchema = z.enum(['pending', 'in_progress', 'completed']);

export const createSyllabusTopicSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  chapterNumber: z.number().int().min(1).max(100),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  targetDate: z.string().regex(isoDateRegex).nullable().optional(),
});

export const updateSyllabusTopicSchema = z.object({
  status: syllabusStatusSchema,
  targetDate: z.string().regex(isoDateRegex).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
});

export type BulkAttendanceInput = z.infer<typeof bulkAttendanceSchema>;
export type CreateBroadcastInput = z.infer<typeof createBroadcastSchema>;
export type CreateBehaviorRatingInput = z.infer<typeof createBehaviorRatingSchema>;
export type UpdatePtaAppointmentInput = z.infer<typeof updatePtaAppointmentSchema>;
export type CreateExamInput = z.infer<typeof createExamSchema>;
export type UpdateExamInput = z.infer<typeof updateExamSchema>;
export type BulkMarksEntryInput = z.infer<typeof bulkMarksEntrySchema>;
export type ListDoubtsQuery = z.infer<typeof listDoubtsQuerySchema>;
export type ResolveDoubtInput = z.infer<typeof resolveDoubtSchema>;
export type CreateSyllabusTopicInput = z.infer<typeof createSyllabusTopicSchema>;
export type UpdateSyllabusTopicInput = z.infer<typeof updateSyllabusTopicSchema>;
