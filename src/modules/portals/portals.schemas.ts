import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

// --- Teacher/Admin feeders for Student Portal ---

export const createHomeworkSchema = z.object({
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(5).max(3000),
  attachmentUrl: z.string().url().nullable().optional(),
  dueDate: z.string().regex(isoDateRegex, 'dueDate must be YYYY-MM-DD'),
});

export const awardBadgeSchema = z.object({
  studentId: z.string().uuid(),
  badgeCode: z.string().trim().min(2).max(40).toUpperCase(),
  title: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).nullable().optional(),
  icon: z.string().trim().max(40).nullable().optional(),
});

// --- Tier 3C: Student Portal Schemas ---

export const submitHomeworkSchema = z.object({
  submissionText: z.string().trim().max(4000).nullable().optional(),
  attachmentUrl: z.string().url().nullable().optional(),
}).refine(
  (data) => Boolean(data.submissionText?.trim() || data.attachmentUrl),
  'Provide either submissionText or attachmentUrl',
);

export const createDoubtTicketSchema = z.object({
  subjectId: z.string().uuid(),
  chapterTopic: z.string().trim().max(160).nullable().optional(),
  question: z.string().trim().min(5).max(3000),
});

export const librarySearchQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(60).optional(),
});

// --- Tier 3D: Parent Portal Schemas ---

export const bookPtaSchema = z.object({
  scheduledStart: z.coerce.date(),
  scheduledEnd: z.coerce.date(),
  parentAgenda: z.string().trim().min(3).max(1000),
});

export type CreateHomeworkInput = z.infer<typeof createHomeworkSchema>;
export type AwardBadgeInput = z.infer<typeof awardBadgeSchema>;
export type SubmitHomeworkInput = z.infer<typeof submitHomeworkSchema>;
export type CreateDoubtTicketInput = z.infer<typeof createDoubtTicketSchema>;
export type LibrarySearchQuery = z.infer<typeof librarySearchQuerySchema>;
export type BookPtaInput = z.infer<typeof bookPtaSchema>;
