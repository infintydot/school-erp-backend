import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Platform-level schema (`saas_core`) shared across the SaaS control plane.
 * Never holds school-private student/teacher/fee records — those live exclusively
 * inside each school's isolated `tenant_<slug>` PostgreSQL schema.
 */
export const saasCore = pgSchema('saas_core');

export const tenantStatusEnum = saasCore.enum('tenant_status', [
  'provisioning',
  'active',
  'suspended',
  'archived',
]);

export const planTierEnum = saasCore.enum('plan_tier', [
  'basic',
  'standard',
  'premium',
]);

export const billingCycleEnum = saasCore.enum('billing_cycle', [
  'monthly',
  'yearly',
]);

export const subscriptionStatusEnum = saasCore.enum('subscription_status', [
  'trialing',
  'active',
  'past_due',
  'cancelled',
]);

export const userRoleEnum = saasCore.enum('user_role', [
  'SUPER_ADMIN',
  'SCHOOL_ADMIN',
  'SUB_ADMIN',
  'HR',
  'ACADEMIC_COORDINATOR',
  'EXAM_COORDINATOR',
  'ACCOUNTS_STAFF',
  'CLASS_TEACHER',
  'SUBJECT_TEACHER',
  'STUDENT',
  'PARENT',
  'VAN_DRIVER',
]);

export const tenants = saasCore.table(
  'tenants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull(),
    schemaName: text('schema_name').notNull(),
    name: text('name').notNull(),
    logoUrl: text('logo_url'),
    customDomain: text('custom_domain'),
    status: tenantStatusEnum('status').notNull().default('provisioning'),
    planTier: planTierEnum('plan_tier').notNull().default('basic'),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    locale: text('locale').notNull().default('en-IN'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tenants_slug_uidx').on(table.slug),
    uniqueIndex('tenants_schema_name_uidx').on(table.schemaName),
    uniqueIndex('tenants_custom_domain_uidx').on(table.customDomain),
    index('tenants_status_idx').on(table.status),
  ],
);

export const subscriptions = saasCore.table(
  'subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    planTier: planTierEnum('plan_tier').notNull().default('basic'),
    billingCycle: billingCycleEnum('billing_cycle').notNull().default('monthly'),
    status: subscriptionStatusEnum('status').notNull().default('trialing'),
    amountMinorUnits: integer('amount_minor_units').notNull().default(0),
    currency: text('currency').notNull().default('INR'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).notNull(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }).notNull(),
    autoSuspendAt: timestamp('auto_suspend_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('subscriptions_tenant_id_idx').on(table.tenantId),
    index('subscriptions_status_period_end_idx').on(table.status, table.currentPeriodEnd),
  ],
);

export const tenantFeatureFlags = saasCore.table(
  'tenant_feature_flags',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    featureKey: text('feature_key').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tenant_feature_flags_tenant_key_uidx').on(table.tenantId, table.featureKey),
    index('tenant_feature_flags_tenant_id_idx').on(table.tenantId),
  ],
);

export const globalAuditLogs = saasCore.table(
  'global_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    actorId: text('actor_id'),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    resource: text('resource').notNull(),
    statusCode: integer('status_code').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('global_audit_logs_created_at_idx').on(table.createdAt),
    index('global_audit_logs_tenant_created_idx').on(table.tenantId, table.createdAt),
    index('global_audit_logs_action_idx').on(table.action),
  ],
);

/**
 * Platform AI settings (single row, id = 'default'). Managed by the platform owner.
 * The API key is stored encrypted (AES-256-GCM) and is never returned to the browser.
 * The defaults below are from the first provider. `ai-settings.service.ts` always writes every column.
 */
export const aiSettings = saasCore.table('ai_settings', {
  id: text('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  provider: text('provider').notNull().default('gemini'),
  chatModel: text('chat_model').notNull().default('gemini-3.5-flash-lite'),
  embeddingModel: text('embedding_model').notNull().default('gemini-embedding-001'),
  embeddingDimensions: integer('embedding_dimensions').notNull().default(768),
  apiKeyEncrypted: text('api_key_encrypted'),
  apiKeyHint: text('api_key_hint'),
  updatedByAuthUserId: text('updated_by_auth_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * AI settings for one school, managed by the platform owner. No row means AI is on and the school uses
 * the platform's default key. The key is stored encrypted, like the one in `ai_settings`.
 */
export const schoolAiSettings = saasCore.table('school_ai_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  apiKeyEncrypted: text('api_key_encrypted'),
  apiKeyHint: text('api_key_hint'),
  lastCheckOk: boolean('last_check_ok'),
  lastCheckMessage: text('last_check_message'),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  updatedByAuthUserId: text('updated_by_auth_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * AI credit rates per model. Credits are what a school's allowance is measured in, so
 * changing a provider price changes margin, not the credits a school has used.
 * Prices are INR per million tokens. Cost is stored on each usage event at the time it happens.
 */
export const aiModelRates = saasCore.table('ai_model_rates', {
  model: text('model').primaryKey(),
  kind: text('kind').notNull(),
  creditsPerThousandInput: numeric('credits_per_thousand_input', { precision: 10, scale: 3 }).notNull(),
  creditsPerThousandOutput: numeric('credits_per_thousand_output', { precision: 10, scale: 3 }).notNull(),
  pricePerMillionInputInr: numeric('price_per_million_input_inr', { precision: 12, scale: 4 }).notNull(),
  pricePerMillionOutputInr: numeric('price_per_million_output_inr', { precision: 12, scale: 4 }).notNull(),
  updatedByAuthUserId: text('updated_by_auth_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * AI packages the platform owner sells. A school's plan copies the numbers when a package is chosen,
 * so changing or removing a package never changes what a school has already bought.
 */
export const aiPackages = saasCore.table('ai_packages', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  /** The school size this package is meant for. Shown as advice, not enforced. */
  maxUsers: integer('max_users').notNull(),
  creditAllowance: integer('credit_allowance').notNull(),
  priceAmountInr: numeric('price_amount_inr', { precision: 12, scale: 2 }).notNull(),
  taxPercent: numeric('tax_percent', { precision: 5, scale: 2 }).notNull().default('18'),
  priceIncludesTax: boolean('price_includes_tax').notNull().default(true),
  updatedByAuthUserId: text('updated_by_auth_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One AI allowance per school per contract year. Covers the yearly fee the school pays up front.
 * credits_used is the running counter that every AI call checks atomically.
 */
export const schoolAiPlans = saasCore.table('school_ai_plans', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  /** The package this plan was made from. Null for a plan with its own numbers. */
  packageName: text('package_name'),
  creditAllowance: integer('credit_allowance').notNull(),
  contractStart: date('contract_start').notNull(),
  contractEnd: date('contract_end').notNull(),
  priceAmountInr: numeric('price_amount_inr', { precision: 12, scale: 2 }).notNull(),
  taxPercent: numeric('tax_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  priceIncludesTax: boolean('price_includes_tax').notNull().default(true),
  creditsUsed: integer('credits_used').notNull().default(0),
  status: text('status').notNull().default('active'),
  updatedByAuthUserId: text('updated_by_auth_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Daily totals per school, feature and model. The platform owner reads this; it holds no student data. */
export const aiUsageDaily = saasCore.table(
  'ai_usage_daily',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    usageDate: date('usage_date').notNull(),
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    requests: integer('requests').notNull().default(0),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    credits: bigint('credits', { mode: 'number' }).notNull().default(0),
    costInr: numeric('cost_inr', { precision: 14, scale: 6 }).notNull().default('0'),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.usageDate, table.feature, table.model] })],
);

export const authUsers = saasCore.table(
  'auth_users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    role: userRoleEnum('role').notNull().default('STUDENT'),
    secondaryRoles: text('secondary_roles').array().notNull().default([]),
    departmentPermissions: text('department_permissions').array().notNull().default([]),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_users_email_uidx').on(table.email),
    index('auth_users_tenant_role_idx').on(table.tenantId, table.role),
  ],
);

export const authSessions = saasCore.table(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('auth_sessions_token_uidx').on(table.token),
    index('auth_sessions_user_id_idx').on(table.userId),
    index('auth_sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const authAccounts = saasCore.table(
  'auth_accounts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('auth_accounts_user_id_idx').on(table.userId),
    uniqueIndex('auth_accounts_provider_account_uidx').on(table.providerId, table.accountId),
  ],
);

export const authVerifications = saasCore.table(
  'auth_verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('auth_verifications_identifier_idx').on(table.identifier),
    index('auth_verifications_expires_at_idx').on(table.expiresAt),
  ],
);

export type TenantRow = typeof tenants.$inferSelect;
export type NewTenantRow = typeof tenants.$inferInsert;
export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type TenantFeatureFlagRow = typeof tenantFeatureFlags.$inferSelect;
export type GlobalAuditLogRow = typeof globalAuditLogs.$inferSelect;
export type AuthUserRow = typeof authUsers.$inferSelect;
export type AuthSessionRow = typeof authSessions.$inferSelect;
