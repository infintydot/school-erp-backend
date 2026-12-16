import { z } from 'zod';
import { SAAS_FEATURE_KEYS } from './features.catalog.js';

export const planTierSchema = z.enum(['basic', 'standard', 'premium']);
export const billingCycleSchema = z.enum(['monthly', 'yearly']);
export const tenantStatusSchema = z.enum(['provisioning', 'active', 'suspended', 'archived']);
export const subscriptionStatusSchema = z.enum(['trialing', 'active', 'past_due', 'cancelled']);

export const onboardSchoolSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().min(3).max(40),
  logoUrl: z.string().url().optional().nullable(),
  customDomain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Must be a valid hostname (e.g. portal.school.edu.in)')
    .optional()
    .nullable(),
  planTier: planTierSchema.default('basic'),
  billingCycle: billingCycleSchema.default('monthly'),
  amountMinorUnits: z.number().int().min(0).default(0),
  currency: z.string().trim().length(3).default('INR'),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kolkata'),
  locale: z.string().trim().min(2).max(16).default('en-IN'),
  academicYearCurrent: z.string().trim().min(4).max(20).default('2026-2027'),
  adminName: z.string().trim().min(2).max(100),
  adminEmail: z.string().trim().email().toLowerCase(),
  adminPassword: z.string().min(8).max(128).optional(),
  featureOverrides: z.record(z.enum(SAAS_FEATURE_KEYS), z.boolean()).optional(),
});

export const listTenantsQuerySchema = z.object({
  status: tenantStatusSchema.optional(),
  planTier: planTierSchema.optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const updateTenantStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'archived']),
  reason: z.string().trim().max(300).optional(),
});

export const upsertSubscriptionSchema = z.object({
  planTier: planTierSchema,
  billingCycle: billingCycleSchema,
  status: subscriptionStatusSchema,
  amountMinorUnits: z.number().int().min(0),
  currency: z.string().trim().length(3).default('INR'),
  currentPeriodStart: z.coerce.date(),
  currentPeriodEnd: z.coerce.date(),
  autoSuspendAt: z.coerce.date().nullable().optional(),
});

export const updateFeaturesSchema = z.object({
  features: z.record(z.enum(SAAS_FEATURE_KEYS), z.boolean()).refine(
    (obj) => Object.keys(obj).length > 0,
    'At least one feature flag must be provided',
  ),
});

export const maintenanceNoticeSchema = z.object({
  title: z.string().trim().min(3).max(120),
  message: z.string().trim().min(5).max(2000),
  severity: z.enum(['info', 'maintenance', 'critical']),
});
export type NoticeInput = z.infer<typeof maintenanceNoticeSchema>;

export const listAuditLogsQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  action: z.string().trim().max(100).optional(),
  actorRole: z.string().trim().max(50).optional(),
  minStatusCode: z.coerce.number().int().min(100).max(599).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// --- Zero-Leak Output DTOs ---

export const tenantSummaryDto = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  customDomain: z.string().nullable(),
  status: tenantStatusSchema,
  planTier: planTierSchema,
  timezone: z.string(),
  locale: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const subscriptionDto = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  planTier: planTierSchema,
  billingCycle: billingCycleSchema,
  status: subscriptionStatusSchema,
  amountMinorUnits: z.number().int(),
  currency: z.string(),
  currentPeriodStart: z.string(),
  currentPeriodEnd: z.string(),
  autoSuspendAt: z.string().nullable(),
  updatedAt: z.string(),
});

export const tenantDetailDto = tenantSummaryDto.extend({
  features: z.record(z.string(), z.boolean()),
  subscription: subscriptionDto.nullable(),
});

export const auditLogDto = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid().nullable(),
  actorId: z.string().nullable(),
  actorRole: z.string().nullable(),
  action: z.string(),
  resource: z.string(),
  statusCode: z.number().int(),
  ipAddress: z.string().nullable(),
  requestId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export type OnboardSchoolInput = z.infer<typeof onboardSchoolSchema>;
export type ListTenantsQuery = z.infer<typeof listTenantsQuerySchema>;
export type UpdateTenantStatusInput = z.infer<typeof updateTenantStatusSchema>;
export type UpsertSubscriptionInput = z.infer<typeof upsertSubscriptionSchema>;
export type UpdateFeaturesInput = z.infer<typeof updateFeaturesSchema>;
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
