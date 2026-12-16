import { z } from 'zod';

/** Only web links: a `javascript:` link would run when a teacher opens it. */
const webUrl = z
  .string()
  .url()
  .max(2000)
  .refine((value) => /^https?:\/\//i.test(value), 'Link must start with http:// or https://');

export const MAX_HOMEWORK_FILES = 5;

export const createHomeworkSchema = z.object({
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(5).max(3000),
  attachmentUrl: webUrl.nullable().optional(),
  dueDate: z.string().date('dueDate must be a real date in YYYY-MM-DD format'),
  /** Leave empty for homework that only gets written feedback. */
  maxMarks: z.number().int().min(1).max(1000).nullable().optional(),
});

export const listHomeworkQuerySchema = z.object({
  classId: z.string().uuid().optional(),
  subjectId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

/** Files travel beside these fields, so "something was submitted" is checked in the service. */
export const submitHomeworkSchema = z.object({
  submissionText: z.string().trim().max(4000).nullable().optional(),
  attachmentUrl: webUrl.nullable().optional(),
  /** Files from the previous attempt to carry into this one. */
  keepFileIds: z.array(z.string().uuid()).max(MAX_HOMEWORK_FILES).default([]),
  /** Attempt the student was editing (0 = none). Stops two devices overwriting each other. */
  baseAttemptNumber: z.number().int().min(0).optional(),
});

export const reviewSubmissionSchema = z
  .object({
    decision: z.enum(['reviewed', 'returned']),
    /** Attempt the teacher actually read. The review fails if the student has replaced it since. */
    attemptNumber: z.number().int().min(1),
    marksObtained: z.number().min(0).max(1000).multipleOf(0.25).nullable().optional(),
    feedback: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((data) => data.decision === 'reviewed' || Boolean(data.feedback), {
    path: ['feedback'],
    message: 'Tell the student what to correct before returning the work',
  });

export type CreateHomeworkInput = z.infer<typeof createHomeworkSchema>;
export type ListHomeworkQuery = z.infer<typeof listHomeworkQuerySchema>;
export type SubmitHomeworkInput = z.infer<typeof submitHomeworkSchema>;
export type ReviewSubmissionInput = z.infer<typeof reviewSubmissionSchema>;
