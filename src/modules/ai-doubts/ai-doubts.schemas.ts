import { z } from 'zod';
import { KNOWLEDGE_DOC_TYPES, MAX_QUESTION_LENGTH } from './doubt-rules.js';
import { ALLOWED_EMBEDDING_DIMENSIONS } from './ai-settings.service.js';

const uuid = z.string().uuid('Invalid UUID');

const documentFields = {
  subjectId: uuid,
  classId: uuid.nullable().optional(),
  chapter: z.string().trim().min(1, 'Chapter is required').max(120),
  docType: z.enum(KNOWLEDGE_DOC_TYPES as [string, ...string[]]),
  title: z.string().trim().min(3, 'Give the document a title').max(160),
};

export const createKnowledgeDocumentSchema = z.object({
  ...documentFields,
  docType: z.enum(KNOWLEDGE_DOC_TYPES as [string, ...string[]]),
  bodyText: z.string().min(20, 'Paste at least a few lines of text').max(200_000),
});

export const knowledgePdfFieldsSchema = z.object(documentFields);

export const subjectQuerySchema = z.object({ subjectId: uuid });

export const askDoubtSchema = z.object({
  subjectId: uuid,
  question: z.string().trim().min(1, 'Type your doubt first').max(MAX_QUESTION_LENGTH),
  chapter: z.string().trim().max(120).nullable().optional(),
});

export const updateSchoolAiSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    apiKey: z.string().trim().max(256).nullable().optional(),
  })
  .strict()
  .refine((body) => body.enabled !== undefined || body.apiKey !== undefined, 'Nothing to change');

export const updateAiSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    chatModel: z.string().trim().min(1).max(120).optional(),
    embeddingModel: z.string().trim().min(1).max(120).optional(),
    embeddingDimensions: z
      .number()
      .int()
      .refine((value) => (ALLOWED_EMBEDDING_DIMENSIONS as readonly number[]).includes(value), 'Unsupported size')
      .optional(),
    apiKey: z.string().trim().max(256).nullable().optional(),
  })
  .strict();
