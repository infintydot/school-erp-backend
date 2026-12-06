import type { TenantRow } from '../../db/schemas/saas.schema.js';

export const SAAS_FEATURE_KEYS = [
  'ai_smart_notes',
  'ai_question_paper',
  'ivr_calls',
  'whatsapp_alerts',
  'bus_tracking',
  'digital_library',
  'gamification',
] as const;

export type SaasFeatureKey = (typeof SAAS_FEATURE_KEYS)[number];

/**
 * Default module bundle enabled when onboarding a school on a given SaaS plan.
 * Super Admin can override any individual flag per school at any time.
 */
export const DEFAULT_PLAN_FEATURES: Readonly<
  Record<TenantRow['planTier'], Readonly<Record<SaasFeatureKey, boolean>>>
> = {
  basic: {
    ai_smart_notes: false,
    ai_question_paper: false,
    ivr_calls: false,
    whatsapp_alerts: true,
    bus_tracking: false,
    digital_library: true,
    gamification: true,
  },
  standard: {
    ai_smart_notes: true,
    ai_question_paper: true,
    ivr_calls: false,
    whatsapp_alerts: true,
    bus_tracking: true,
    digital_library: true,
    gamification: true,
  },
  premium: {
    ai_smart_notes: true,
    ai_question_paper: true,
    ivr_calls: true,
    whatsapp_alerts: true,
    bus_tracking: true,
    digital_library: true,
    gamification: true,
  },
};
