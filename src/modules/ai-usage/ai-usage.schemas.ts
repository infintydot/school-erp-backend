import { z } from 'zod';
import { USAGE_RANGES } from './ai-usage.rules.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD');

export const classParamSchema = z.object({ classId: z.string().uuid('Invalid class') });
export const studentParamSchema = z.object({
  studentId: z.string().uuid('Invalid student'),
  subjectId: z.string().uuid('Invalid subject'),
});
export const subjectParamSchema = z.object({ subjectId: z.string().uuid('Invalid subject') });
export const schoolParamSchema = z.object({ tenantId: z.string().uuid('Invalid school') });
export const modelParamSchema = z.object({ model: z.string().min(1).max(120) });

export const aiSwitchSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(200).nullable().optional(),
});

/** Null removes the limit. To stop a class completely, use its on/off switch. */
export const classLimitSchema = z.object({
  creditLimit: z.number().int('Use a whole number').min(1, 'Use 1 or more').max(100_000_000).nullable(),
});

/** The same bounds as the database column. */
export const dailyLimitSchema = z.object({
  limit: z.number().int('Use a whole number').min(1, 'Use 1 or more').max(200, 'Use 200 or less'),
});

export const rateSchema = z.object({
  kind: z.enum(['chat', 'embedding']),
  creditsPerThousandInput: z.number().min(0).max(1000),
  creditsPerThousandOutput: z.number().min(0).max(1000),
  pricePerMillionInputInr: z.number().min(0).max(1_000_000),
  pricePerMillionOutputInr: z.number().min(0).max(1_000_000),
});

export const packageParamSchema = z.object({ packageId: z.string().uuid('Invalid package') });

export const packageSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(60),
  maxUsers: z.number().int().min(1).max(100_000),
  creditAllowance: z.number().int().min(1).max(100_000_000),
  priceAmountInr: z.number().min(0).max(100_000_000),
  taxPercent: z.number().min(0).max(100),
  priceIncludesTax: z.boolean(),
});

export const planSchema = z
  .object({
    packageName: z.string().trim().min(1).max(60).nullable().default(null),
    creditAllowance: z.number().int().min(0).max(100_000_000),
    contractStart: isoDate,
    contractEnd: isoDate,
    priceAmountInr: z.number().min(0).max(100_000_000),
    taxPercent: z.number().min(0).max(100),
    priceIncludesTax: z.boolean(),
    status: z.enum(['active', 'suspended']),
  })
  .refine((plan) => plan.contractEnd >= plan.contractStart, {
    message: 'The contract end date must be on or after the start date',
    path: ['contractEnd'],
  });

export const rangeQuerySchema = z.object({ range: z.enum(USAGE_RANGES).default('30d') });
export const teacherUsageQuerySchema = rangeQuerySchema.extend({
  classId: z.string().uuid('Invalid class').optional(),
});
