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

/** Without a date the sheet is for today in the school's timezone. */
export const attendanceSheetQuerySchema = z.object({
  classId: z.string().uuid(),
  date: z.string().regex(isoDateRegex, 'date must be YYYY-MM-DD').optional(),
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

/** Quarter-mark steps add up exactly, so totals never drift. */
const quarterSteps = 'Use steps of 0.25 marks';

export const examSectionSchema = z.object({
  label: z.string().trim().min(1).max(60),
  marksPerQuestion: z.number().positive().max(100).multipleOf(0.25, quarterSteps),
  /** Questions the student has to answer ("any 4 of 6" = 4). */
  questionCount: z.number().int().min(1).max(200),
});

const examSectionsSchema = z
  .array(examSectionSchema)
  .max(10)
  .refine(
    (sections) => new Set(sections.map((s) => s.label.toLowerCase())).size === sections.length,
    'Each section needs a different name',
  );

export function sectionsTotal(
  sections: ReadonlyArray<{ marksPerQuestion: number; questionCount: number }>,
): number {
  return sections.reduce((sum, s) => sum + s.marksPerQuestion * s.questionCount, 0);
}

export const createExamSchema = z
  .object({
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
    /** Left out: the total of the sections, or 100 without sections. */
    maxMarks: z.number().positive().max(1000).optional(),
    chapterTopic: z.string().trim().max(200).nullable().optional(),
    sections: examSectionsSchema.default([]),
  })
  .superRefine((exam, ctx) => {
    if (exam.sections.length === 0) return;
    const total = sectionsTotal(exam.sections);
    let message: string | null = null;
    if (total > 1000) message = 'Sections add up to more than 1000 marks';
    else if (exam.maxMarks !== undefined && exam.maxMarks !== total) {
      message = `Sections add up to ${total} marks, but the exam is out of ${exam.maxMarks}`;
    }
    if (message) ctx.addIssue({ code: 'custom', path: ['sections'], message });
  })
  .transform((exam) => ({
    ...exam,
    maxMarks: exam.maxMarks ?? (exam.sections.length > 0 ? sectionsTotal(exam.sections) : 100),
  }));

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

export const setExamSectionsSchema = z.object({
  /** Empty = go back to a single total per student. */
  sections: examSectionsSchema,
  /** Required when marks were already entered, because they no longer fit the new sections. */
  clearMarks: z.boolean().default(false),
});

export const bulkMarksEntrySchema = z
  .object({
    entries: z
      .array(
        z.object({
          studentId: z.string().uuid(),
          /** For exams without sections. With sections the server adds up `sectionMarks`. */
          marksObtained: z.number().min(0).optional(),
          sectionMarks: z
            .array(
              z.object({
                sectionId: z.string().uuid(),
                marksObtained: z.number().min(0).multipleOf(0.25, quarterSteps),
              }),
            )
            .max(10)
            .optional(),
          isAbsent: z.boolean().default(false),
          remarks: z.string().trim().max(300).nullable().optional(),
        }),
      )
      .max(200)
      .default([]),
    /** Students whose saved marks should be removed (draft only). */
    clearStudentIds: z.array(z.string().uuid()).max(200).default([]),
  })
  .superRefine((input, ctx) => {
    const ids = [...input.entries.map((e) => e.studentId), ...input.clearStudentIds];
    let message: string | null = null;
    if (ids.length === 0) message = 'Enter marks for at least one student';
    else if (new Set(ids).size !== ids.length) message = 'A student is listed more than once';
    if (message) ctx.addIssue({ code: 'custom', path: ['entries'], message });
  });

export const publishMarksSchema = z.object({
  /** Confirms publishing while some students still have no marks. */
  allowMissing: z.boolean().default(false),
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
export type ExamSectionInput = z.infer<typeof examSectionSchema>;
export type SetExamSectionsInput = z.infer<typeof setExamSectionsSchema>;
export type PublishMarksInput = z.infer<typeof publishMarksSchema>;
export type BulkMarksEntryInput = z.infer<typeof bulkMarksEntrySchema>;
export type ListDoubtsQuery = z.infer<typeof listDoubtsQuerySchema>;
export type ResolveDoubtInput = z.infer<typeof resolveDoubtSchema>;
export type CreateSyllabusTopicInput = z.infer<typeof createSyllabusTopicSchema>;
export type UpdateSyllabusTopicInput = z.infer<typeof updateSyllabusTopicSchema>;

export const classAnalyticsQuerySchema = z.object({
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
});
