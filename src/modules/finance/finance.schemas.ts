import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const feeCategorySchema = z.enum([
  'admission',
  'term',
  'uniform',
  'book',
  'transport',
  'previous_due',
  'other',
]);

export const createFeeStructureSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid().nullable().optional(),
  category: feeCategorySchema,
  name: z.string().trim().min(2).max(160),
  amountMinorUnits: z.number().int().min(100), // at least ₹1.00 (100 paise)
  dueDate: z.string().regex(isoDateRegex, 'dueDate must be YYYY-MM-DD'),
});

export const assignFeeLedgerSchema = z.object({
  feeStructureId: z.string().uuid(),
  classId: z.string().uuid().optional(),
  studentId: z.string().uuid().optional(),
}).refine(
  (data) => Boolean(data.classId || data.studentId),
  'Provide either classId (bulk assign) or studentId',
);

export const recordOfflinePaymentSchema = z.object({
  ledgerId: z.string().uuid(),
  amountMinorUnits: z.number().int().positive(),
  paymentMethod: z.enum(['cash', 'cheque', 'upi', 'card', 'netbanking']),
  gatewayPaymentId: z.string().trim().max(120).optional(),
});

export const initiateOnlinePaymentSchema = z.object({
  ledgerId: z.string().uuid(),
  amountMinorUnits: z.number().int().positive(),
  paymentMethod: z.enum(['upi', 'card', 'netbanking']).default('upi'),
});

export const paymentWebhookPayloadSchema = z.object({
  gatewayOrderId: z.string().min(4).max(120),
  gatewayPaymentId: z.string().min(4).max(120),
  amountMinorUnits: z.number().int().positive(),
  status: z.enum(['captured', 'failed']),
});

export type CreateFeeStructureInput = z.infer<typeof createFeeStructureSchema>;
export type AssignFeeLedgerInput = z.infer<typeof assignFeeLedgerSchema>;
export type RecordOfflinePaymentInput = z.infer<typeof recordOfflinePaymentSchema>;
export type InitiateOnlinePaymentInput = z.infer<typeof initiateOnlinePaymentSchema>;
export type PaymentWebhookPayload = z.infer<typeof paymentWebhookPayloadSchema>;
