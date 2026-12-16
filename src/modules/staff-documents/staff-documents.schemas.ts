import { z } from 'zod';

export const STAFF_DOCUMENT_TYPES = [
  'aadhaar',
  'pan',
  'degree_certificate',
  'experience_certificate',
  'police_verification',
  'other',
] as const;

export type StaffDocumentType = (typeof STAFF_DOCUMENT_TYPES)[number];

export const STAFF_DOCUMENT_STATUSES = ['uploaded', 'verified', 'rejected'] as const;

export type StaffDocumentStatus = (typeof STAFF_DOCUMENT_STATUSES)[number];

export const STAFF_DOCUMENT_DEFAULT_TITLES: Record<StaffDocumentType, string> = {
  aadhaar: 'Aadhaar Card',
  pan: 'PAN Card',
  degree_certificate: 'Degree / B.Ed Certificate',
  experience_certificate: 'Experience Certificate',
  police_verification: 'Police Verification',
  other: 'Staff Document',
};

export { MAX_DOCUMENT_SIZE_BYTES } from '../../lib/upload-validation.js';

export const uploadStaffDocumentMetaSchema = z.object({
  documentType: z.enum(STAFF_DOCUMENT_TYPES).default('other'),
  title: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  documentNumberMasked: z
    .string()
    .trim()
    .max(32)
    .refine(value => !value || /^(?:XXXX-XXXX-\d{4}|[A-Z]{5}\*{4}[A-Z])$/.test(value), "Use a masked Aadhaar or PAN number")
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  remarks: z
    .string()
    .trim()
    .max(400)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const updateStaffDocumentSchema = z.object({
  verificationStatus: z.enum(STAFF_DOCUMENT_STATUSES).optional(),
  documentType: z.enum(STAFF_DOCUMENT_TYPES).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  remarks: z.string().trim().max(400).nullable().optional(),
});

export const staffDocumentDto = z.object({
  id: z.string().uuid(),
  staffId: z.string().uuid(),
  documentType: z.string(),
  title: z.string(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  documentNumberMasked: z.string().nullable(),
  verificationStatus: z.enum(STAFF_DOCUMENT_STATUSES),
  remarks: z.string().nullable(),
  uploadedByUserId: z.string(),
  createdAt: z.coerce.date().transform((d) => d.toISOString()),
  updatedAt: z.coerce.date().transform((d) => d.toISOString()),
});

export const presignedDocumentUrlDto = z.object({
  id: z.string().uuid(),
  fileName: z.string(),
  contentType: z.string(),
  url: z.string().url(),
  expiresInSeconds: z.number().int().positive(),
});

export type UploadStaffDocumentMeta = z.infer<typeof uploadStaffDocumentMetaSchema>;
export type UpdateStaffDocumentInput = z.infer<typeof updateStaffDocumentSchema>;
