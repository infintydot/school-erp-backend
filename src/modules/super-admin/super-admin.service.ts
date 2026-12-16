import crypto from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, count, desc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { getSaasDb, type SaasDb } from '../../db/client.js';
import {
  authAccounts,
  authUsers,
  globalAuditLogs,
  subscriptions,
  tenantFeatureFlags,
  tenants,
  type GlobalAuditLogRow,
  type SubscriptionRow,
  type TenantRow,
} from '../../db/schemas/saas.schema.js';
import { dropTenantSchema, provisionTenantSchema } from '../../db/tenant/provisioner.js';
import { normalizeTenantSlug, toTenantSchemaName } from '../../db/tenant/schema-name.js';
import type { PgTenantRepository } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import { PgGlobalAuditLogger, type AuditLogger } from './audit.service.js';
import { DEFAULT_PLAN_FEATURES, SAAS_FEATURE_KEYS, type SaasFeatureKey } from './features.catalog.js';
import type {
  NoticeInput,
  ListAuditLogsQuery,
  ListTenantsQuery,
  OnboardSchoolInput,
  UpdateFeaturesInput,
  UpdateTenantStatusInput,
  UpsertSubscriptionInput,
} from './super-admin.schemas.js';

export interface ActorMeta {
  actorId: string;
  actorRole: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface SerializedTenant {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  customDomain: string | null;
  status: TenantRow['status'];
  planTier: TenantRow['planTier'];
  timezone: string;
  locale: string;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedSubscription {
  id: string;
  tenantId: string;
  planTier: SubscriptionRow['planTier'];
  billingCycle: SubscriptionRow['billingCycle'];
  status: SubscriptionRow['status'];
  amountMinorUnits: number;
  currency: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  autoSuspendAt: string | null;
  updatedAt: string;
}

export interface SerializedTenantDetail extends SerializedTenant {
  features: Record<string, boolean>;
  subscription: SerializedSubscription | null;
}

export interface OnboardSchoolResult {
  tenant: SerializedTenantDetail;
  adminAccount: {
    id: string;
    name: string;
    email: string;
    role: 'SCHOOL_ADMIN';
    temporaryPassword?: string;
  };
}

export interface PlatformOverview {
  tenants: {
    total: number;
    active: number;
    suspended: number;
    provisioning: number;
  };
  subscriptions: {
    pastDue: number;
    expiringWithin7Days: number;
  };
  revenue?: {
    monthlyRecurringMinorUnits: number;
  };
  security: {
    unauthorizedAttemptsLast24h: number;
  };
}

export interface PaginatedResult<T> {
  items: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface SerializedAuditLog {
  id: string;
  tenantId: string | null;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  resource: string;
  statusCode: number;
  ipAddress: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SuperAdminService {
  publishNotice(input: NoticeInput, actor: ActorMeta): Promise<SerializedAuditLog>;
  getPlatformOverview(): Promise<PlatformOverview>;
  listTenants(query: ListTenantsQuery): Promise<PaginatedResult<SerializedTenant>>;
  getTenantById(tenantId: string): Promise<SerializedTenantDetail>;
  onboardSchool(input: OnboardSchoolInput, actor: ActorMeta): Promise<OnboardSchoolResult>;
  updateTenantStatus(
    tenantId: string,
    input: UpdateTenantStatusInput,
    actor: ActorMeta,
  ): Promise<SerializedTenant>;
  deleteTenant(
    tenantId: string,
    actor: ActorMeta,
  ): Promise<{ deleted: true; id: string; slug: string; name: string }>;
  upsertSubscription(
    tenantId: string,
    input: UpsertSubscriptionInput,
    actor: ActorMeta,
  ): Promise<SerializedSubscription>;
  listDueSubscriptions(withinDays: number): Promise<SerializedSubscription[]>;
  enforceOverdueSuspensions(actor: ActorMeta): Promise<{ suspendedTenantIds: string[] }>;
  getTenantFeatures(tenantId: string): Promise<Record<string, boolean>>;
  updateTenantFeatures(
    tenantId: string,
    input: UpdateFeaturesInput,
    actor: ActorMeta,
  ): Promise<Record<string, boolean>>;
  listAuditLogs(query: ListAuditLogsQuery): Promise<PaginatedResult<SerializedAuditLog>>;
}

function serializeTenant(row: TenantRow): SerializedTenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    logoUrl: row.logoUrl,
    customDomain: row.customDomain,
    status: row.status,
    planTier: row.planTier,
    timezone: row.timezone,
    locale: row.locale,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeSubscription(row: SubscriptionRow): SerializedSubscription {
  return {
    id: row.id,
    tenantId: row.tenantId,
    planTier: row.planTier,
    billingCycle: row.billingCycle,
    status: row.status,
    amountMinorUnits: row.amountMinorUnits,
    currency: row.currency,
    currentPeriodStart: row.currentPeriodStart.toISOString(),
    currentPeriodEnd: row.currentPeriodEnd.toISOString(),
    autoSuspendAt: row.autoSuspendAt ? row.autoSuspendAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeAuditLog(row: GlobalAuditLogRow): SerializedAuditLog {
  return {
    id: row.id,
    tenantId: row.tenantId,
    actorId: row.actorId,
    actorRole: row.actorRole,
    action: row.action,
    resource: row.resource,
    statusCode: row.statusCode,
    ipAddress: row.ipAddress,
    requestId: row.requestId,
    metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
  };
}

function generateTempPassword(): string {
  // 16-char URL-safe random password with mixed complexity
  return `Sch@${crypto.randomBytes(9).toString('base64url')}9`;
}

export class PgSuperAdminService implements SuperAdminService {
  private readonly dbProvider: () => SaasDb;
  private readonly auditLogger: AuditLogger;
  private readonly tenantCacheInvalidator?: (slug: string, customDomain?: string | null) => void;

  constructor(deps?: {
    dbProvider?: () => SaasDb;
    auditLogger?: AuditLogger;
    tenantRepository?: PgTenantRepository;
  }) {
    this.dbProvider = deps?.dbProvider ?? getSaasDb;
    this.auditLogger = deps?.auditLogger ?? new PgGlobalAuditLogger(this.dbProvider);
    if (deps?.tenantRepository) {
      const repo = deps.tenantRepository;
      this.tenantCacheInvalidator = (slug, customDomain) => repo.invalidate(slug, customDomain);
    }
  }

  async getPlatformOverview(): Promise<PlatformOverview> {
    const db = this.dbProvider();
    const now = new Date();
    const in7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [tenantCounts, pastDueRes, expiringRes, securityRes, activeSubs] = await Promise.all([
      db
        .select({
          status: tenants.status,
          total: count(),
        })
        .from(tenants)
        .groupBy(tenants.status),
      db
        .select({ total: count() })
        .from(subscriptions)
        .where(eq(subscriptions.status, 'past_due')),
      db
        .select({ total: count() })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.status, 'active'),
            gte(subscriptions.currentPeriodEnd, now),
            lte(subscriptions.currentPeriodEnd, in7Days),
          ),
        ),
      db
        .select({ total: count() })
        .from(globalAuditLogs)
        .where(
          and(
            gte(globalAuditLogs.createdAt, last24h),
            or(eq(globalAuditLogs.statusCode, 401), eq(globalAuditLogs.statusCode, 403)),
          ),
        ),
      db
        .select({
          billingCycle: subscriptions.billingCycle,
          amountMinorUnits: subscriptions.amountMinorUnits,
        })
        .from(subscriptions)
        .where(eq(subscriptions.status, 'active')),
    ]);

    const byStatus: Record<string, number> = {};
    let totalTenants = 0;
    for (const row of tenantCounts) {
      byStatus[row.status] = Number(row.total);
      totalTenants += Number(row.total);
    }

    const monthlyRecurringMinorUnits = activeSubs.reduce((sum, s) => {
      const monthly =
        s.billingCycle === 'yearly'
          ? Math.round(s.amountMinorUnits / 12)
          : s.amountMinorUnits;
      return sum + monthly;
    }, 0);

    return {
      tenants: {
        total: totalTenants,
        active: byStatus['active'] ?? 0,
        suspended: byStatus['suspended'] ?? 0,
        provisioning: byStatus['provisioning'] ?? 0,
      },
      subscriptions: {
        pastDue: Number(pastDueRes[0]?.total ?? 0),
        expiringWithin7Days: Number(expiringRes[0]?.total ?? 0),
      },
      revenue: {
        monthlyRecurringMinorUnits,
      },
      security: {
        unauthorizedAttemptsLast24h: Number(securityRes[0]?.total ?? 0),
      },
    };
  }

  async listTenants(query: ListTenantsQuery): Promise<PaginatedResult<SerializedTenant>> {
    const db = this.dbProvider();
    const conditions = [];

    if (query.status) {
      conditions.push(eq(tenants.status, query.status));
    }
    if (query.planTier) {
      conditions.push(eq(tenants.planTier, query.planTier));
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      conditions.push(or(ilike(tenants.name, pattern), ilike(tenants.slug, pattern)));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const offset = (query.page - 1) * query.limit;

    const [rows, totalRes] = await Promise.all([
      db
        .select()
        .from(tenants)
        .where(whereClause)
        .orderBy(desc(tenants.createdAt))
        .limit(query.limit)
        .offset(offset),
      db.select({ total: count() }).from(tenants).where(whereClause),
    ]);

    const plans = rows.length ? await db
      .selectDistinctOn([subscriptions.tenantId])
      .from(subscriptions)
      .where(inArray(subscriptions.tenantId, rows.map(row => row.id)))
      .orderBy(subscriptions.tenantId, desc(subscriptions.updatedAt), desc(subscriptions.id)) : [];
    const bySchool = new Map(plans.map(plan => [plan.tenantId, serializeSubscription(plan)]));
    const total = Number(totalRes[0]?.total ?? 0);
    return {
      items: rows.map(row => ({ ...serializeTenant(row), subscription: bySchool.get(row.id) ?? null })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  }

  async getTenantById(tenantId: string): Promise<SerializedTenantDetail> {
    const db = this.dbProvider();
    const tenantRows = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    const tenant = tenantRows[0];
    if (!tenant) {
      throw new NotFoundError('School tenant not found');
    }

    const [flagRows, subRows] = await Promise.all([
      db
        .select()
        .from(tenantFeatureFlags)
        .where(eq(tenantFeatureFlags.tenantId, tenant.id)),
      db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.tenantId, tenant.id))
        .orderBy(desc(subscriptions.updatedAt))
        .limit(1),
    ]);

    const features: Record<string, boolean> = {};
    for (const flag of flagRows) {
      features[flag.featureKey] = flag.enabled;
    }

    return {
      ...serializeTenant(tenant),
      features,
      subscription: subRows[0] ? serializeSubscription(subRows[0]) : null,
    };
  }

  async onboardSchool(
    input: OnboardSchoolInput,
    actor: ActorMeta,
  ): Promise<OnboardSchoolResult> {
    const db = this.dbProvider();
    const slug = normalizeTenantSlug(input.slug);
    const schemaName = toTenantSchemaName(slug);

    // 1. Verify slug, customDomain, and adminEmail uniqueness
    const [existingTenant, existingEmail] = await Promise.all([
      db
        .select({ id: tenants.id, slug: tenants.slug, customDomain: tenants.customDomain })
        .from(tenants)
        .where(
          input.customDomain
            ? or(eq(tenants.slug, slug), eq(tenants.customDomain, input.customDomain))
            : eq(tenants.slug, slug),
        )
        .limit(1),
      db
        .select({ id: authUsers.id })
        .from(authUsers)
        .where(eq(authUsers.email, input.adminEmail))
        .limit(1),
    ]);

    if (existingTenant[0]) {
      throw new ConflictError('A school with this slug or custom domain already exists');
    }
    if (existingEmail[0]) {
      throw new ConflictError('An account with this School Admin email already exists');
    }

    // 2. Insert tenant in `provisioning` state
    const [createdTenant] = await db
      .insert(tenants)
      .values({
        slug,
        schemaName,
        name: input.name,
        logoUrl: input.logoUrl ?? null,
        customDomain: input.customDomain ?? null,
        status: 'provisioning',
        planTier: input.planTier,
        timezone: input.timezone,
        locale: input.locale,
      })
      .returning();

    if (!createdTenant) {
      throw new Error('Failed to insert tenant record');
    }

    // 3. Provision isolated Neon PostgreSQL schema (`tenant_<slug>`) + baseline tables,
    //    and atomically persist flags, subscription, admin user, and activate tenant.
    //    If any step fails, clean up the partial `provisioning` tenant row so slug retry works.
    let createdSub: SubscriptionRow | undefined;
    let activatedTenant: TenantRow | undefined;
    const resolvedFeatures: Record<string, boolean> = {};
    const generatedPassword = input.adminPassword ? undefined : generateTempPassword();
    const adminUserId = crypto.randomUUID();

    try {
      await provisionTenantSchema({
        schemaName,
        schoolName: input.name,
        contactEmail: input.adminEmail,
        academicYearCurrent: input.academicYearCurrent,
      });

      // 4. Compute & insert initial feature flags
      const defaultBundle = DEFAULT_PLAN_FEATURES[input.planTier];
      const flagValues = SAAS_FEATURE_KEYS.map((key: SaasFeatureKey) => {
        const enabled = input.featureOverrides?.[key] ?? defaultBundle[key];
        resolvedFeatures[key] = enabled;
        return {
          tenantId: createdTenant.id,
          featureKey: key,
          enabled,
        };
      });

      // 5. Compute initial subscription period
      const periodStart = new Date();
      const durationDays = input.billingCycle === 'yearly' ? 365 : 30;
      const periodEnd = new Date(periodStart.getTime() + durationDays * 24 * 60 * 60 * 1000);

      // 6. Prepare initial SCHOOL_ADMIN credentials (Better Auth compatible scrypt hash)
      const rawPassword = input.adminPassword ?? generatedPassword!;
      const passwordHash = await hashPassword(rawPassword);
      const accountId = crypto.randomUUID();

      // 7. Persist flags, subscription, admin user, and activate tenant atomically
      const [sub, updated] = await db.transaction(async (tx) => {
        await tx.insert(tenantFeatureFlags).values(flagValues);

        const [insertedSub] = await tx
          .insert(subscriptions)
          .values({
            tenantId: createdTenant.id,
            planTier: input.planTier,
            billingCycle: input.billingCycle,
            status: input.amountMinorUnits > 0 ? 'active' : 'trialing',
            amountMinorUnits: input.amountMinorUnits,
            currency: input.currency.toUpperCase(),
            currentPeriodStart: periodStart,
            currentPeriodEnd: periodEnd,
          })
          .returning();

        await tx.insert(authUsers).values({
          id: adminUserId,
          name: input.adminName,
          email: input.adminEmail,
          emailVerified: true,
          role: 'SCHOOL_ADMIN',
          secondaryRoles: [],
          tenantId: createdTenant.id,
          isActive: true,
        });

        await tx.insert(authAccounts).values({
          id: accountId,
          accountId: adminUserId,
          providerId: 'credential',
          userId: adminUserId,
          password: passwordHash,
        });

        const [activated] = await tx
          .update(tenants)
          .set({ status: 'active', updatedAt: new Date() })
          .where(eq(tenants.id, createdTenant.id))
          .returning();

        return [insertedSub, activated] as const;
      });
      createdSub = sub;
      activatedTenant = updated;
    } catch (err) {
      // Compensating cleanup: remove partial tenant record stuck in `provisioning`
      try {
        await db.delete(tenants).where(eq(tenants.id, createdTenant.id));
      } catch {
        // Best-effort cleanup; surface original error
      }
      throw err;
    }

    this.tenantCacheInvalidator?.(slug, input.customDomain);

    await this.auditLogger.record({
      tenantId: createdTenant.id,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'TENANT_ONBOARDED',
      resource: `/api/v1/super-admin/tenants/${createdTenant.id}`,
      statusCode: 201,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      requestId: actor.requestId,
      metadata: {
        slug,
        planTier: input.planTier,
        adminEmail: input.adminEmail,
      },
    });

    return {
      tenant: {
        ...serializeTenant(activatedTenant ?? createdTenant),
        features: resolvedFeatures,
        subscription: createdSub ? serializeSubscription(createdSub) : null,
      },
      adminAccount: {
        id: adminUserId,
        name: input.adminName,
        email: input.adminEmail,
        role: 'SCHOOL_ADMIN',
        ...(generatedPassword ? { temporaryPassword: generatedPassword } : {}),
      },
    };
  }

  async updateTenantStatus(
    tenantId: string,
    input: UpdateTenantStatusInput,
    actor: ActorMeta,
  ): Promise<SerializedTenant> {
    const db = this.dbProvider();
    const [updated] = await db
      .update(tenants)
      .set({ status: input.status, updatedAt: new Date() })
      .where(eq(tenants.id, tenantId))
      .returning();

    if (!updated) {
      throw new NotFoundError('School tenant not found');
    }

    this.tenantCacheInvalidator?.(updated.slug, updated.customDomain);

    await this.auditLogger.record({
      tenantId: updated.id,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: `TENANT_STATUS_${input.status.toUpperCase()}`,
      resource: `/api/v1/super-admin/tenants/${updated.id}/status`,
      statusCode: 200,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      requestId: actor.requestId,
      metadata: {
        slug: updated.slug,
        newStatus: input.status,
        reason: input.reason ?? null,
      },
    });

    return serializeTenant(updated);
  }

  async deleteTenant(
    tenantId: string,
    actor: ActorMeta,
  ): Promise<{ deleted: true; id: string; slug: string; name: string }> {
    const db = this.dbProvider();
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      throw new NotFoundError('School tenant not found');
    }

    // 1. Permanently drop the isolated school PostgreSQL schema first
    await dropTenantSchema(tenant.schemaName);

    // 2. Delete tenant record (cascades to subscriptions, feature flags, auth_users -> sessions/accounts)
    await db.delete(tenants).where(eq(tenants.id, tenant.id));

    this.tenantCacheInvalidator?.(tenant.slug, tenant.customDomain);

    await this.auditLogger.record({
      tenantId: null,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'TENANT_DELETED',
      resource: `/api/v1/super-admin/tenants/${tenant.id}`,
      statusCode: 200,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      requestId: actor.requestId,
      metadata: {
        deletedTenantId: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        schemaName: tenant.schemaName,
      },
    });

    return {
      deleted: true,
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
    };
  }

  async upsertSubscription(
    tenantId: string,
    input: UpsertSubscriptionInput,
    actor: ActorMeta,
  ): Promise<SerializedSubscription> {
    if (input.currentPeriodEnd <= input.currentPeriodStart) {
      throw new BadRequestError('currentPeriodEnd must be after currentPeriodStart');
    }

    const db = this.dbProvider();
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      throw new NotFoundError('School tenant not found');
    }

    const existingSubs = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .orderBy(desc(subscriptions.updatedAt))
      .limit(1);

    const saved = await db.transaction(async (tx) => {
      await tx
        .update(tenants)
        .set({ planTier: input.planTier, updatedAt: new Date() })
        .where(eq(tenants.id, tenantId));

      if (existingSubs[0]) {
        const [updated] = await tx
          .update(subscriptions)
          .set({
            planTier: input.planTier,
            billingCycle: input.billingCycle,
            status: input.status,
            amountMinorUnits: input.amountMinorUnits,
            currency: input.currency.toUpperCase(),
            currentPeriodStart: input.currentPeriodStart,
            currentPeriodEnd: input.currentPeriodEnd,
            autoSuspendAt: input.autoSuspendAt ?? null,
            updatedAt: new Date(),
          })
          .where(eq(subscriptions.id, existingSubs[0].id))
          .returning();
        return updated!;
      }

      const [inserted] = await tx
        .insert(subscriptions)
        .values({
          tenantId,
          planTier: input.planTier,
          billingCycle: input.billingCycle,
          status: input.status,
          amountMinorUnits: input.amountMinorUnits,
          currency: input.currency.toUpperCase(),
          currentPeriodStart: input.currentPeriodStart,
          currentPeriodEnd: input.currentPeriodEnd,
          autoSuspendAt: input.autoSuspendAt ?? null,
        })
        .returning();
      return inserted!;
    });

    this.tenantCacheInvalidator?.(tenant.slug, tenant.customDomain);

    await this.auditLogger.record({
      tenantId,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'SUBSCRIPTION_UPDATED',
      resource: `/api/v1/super-admin/tenants/${tenantId}/subscription`,
      statusCode: 200,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      requestId: actor.requestId,
      metadata: {
        planTier: input.planTier,
        status: input.status,
        billingCycle: input.billingCycle,
      },
    });

    return serializeSubscription(saved);
  }

  async listDueSubscriptions(withinDays: number): Promise<SerializedSubscription[]> {
    const db = this.dbProvider();
    const cutoff = new Date(Date.now() + withinDays * 24 * 60 * 60 * 1000);

    const rows = await db
      .select()
      .from(subscriptions)
      .where(
        or(
          eq(subscriptions.status, 'past_due'),
          and(eq(subscriptions.status, 'active'), lte(subscriptions.currentPeriodEnd, cutoff)),
        ),
      )
      .orderBy(subscriptions.currentPeriodEnd);

    return rows.map(serializeSubscription);
  }

  async enforceOverdueSuspensions(actor: ActorMeta): Promise<{ suspendedTenantIds: string[] }> {
    const db = this.dbProvider();
    const now = new Date();

    const overdueSubs = await db
      .select({
        tenantId: subscriptions.tenantId,
        slug: tenants.slug,
        customDomain: tenants.customDomain,
      })
      .from(subscriptions)
      .innerJoin(tenants, eq(subscriptions.tenantId, tenants.id))
      .where(
        and(
          eq(subscriptions.status, 'past_due'),
          eq(tenants.status, 'active'),
          lte(subscriptions.autoSuspendAt, now),
        ),
      );

    const suspendedTenantIds: string[] = [];

    for (const item of overdueSubs) {
      await db
        .update(tenants)
        .set({ status: 'suspended', updatedAt: now })
        .where(eq(tenants.id, item.tenantId));

      this.tenantCacheInvalidator?.(item.slug, item.customDomain);
      suspendedTenantIds.push(item.tenantId);

      await this.auditLogger.record({
        tenantId: item.tenantId,
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: 'TENANT_AUTO_SUSPENDED',
        resource: `/api/v1/super-admin/subscriptions/enforce-overdue`,
        statusCode: 200,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
        requestId: actor.requestId,
        metadata: { slug: item.slug, reason: 'Overdue SaaS subscription' },
      });
    }

    return { suspendedTenantIds };
  }

  async getTenantFeatures(tenantId: string): Promise<Record<string, boolean>> {
    const db = this.dbProvider();
    const [tenant] = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      throw new NotFoundError('School tenant not found');
    }

    const rows = await db
      .select()
      .from(tenantFeatureFlags)
      .where(eq(tenantFeatureFlags.tenantId, tenantId));

    const result: Record<string, boolean> = {};
    for (const row of rows) {
      result[row.featureKey] = row.enabled;
    }
    return result;
  }

  async updateTenantFeatures(
    tenantId: string,
    input: UpdateFeaturesInput,
    actor: ActorMeta,
  ): Promise<Record<string, boolean>> {
    const db = this.dbProvider();
    const [tenant] = await db
      .select({ id: tenants.id, slug: tenants.slug, customDomain: tenants.customDomain })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      throw new NotFoundError('School tenant not found');
    }

    const entries = Object.entries(input.features) as Array<[SaasFeatureKey, boolean]>;

    await db.transaction(async (tx) => {
      for (const [featureKey, enabled] of entries) {
        await tx
          .insert(tenantFeatureFlags)
          .values({
            tenantId,
            featureKey,
            enabled,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [tenantFeatureFlags.tenantId, tenantFeatureFlags.featureKey],
            set: {
              enabled: sql`excluded.enabled`,
              updatedAt: new Date(),
            },
          });
      }
    });

    this.tenantCacheInvalidator?.(tenant.slug, tenant.customDomain);

    await this.auditLogger.record({
      tenantId,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      action: 'TENANT_FEATURES_UPDATED',
      resource: `/api/v1/super-admin/tenants/${tenantId}/features`,
      statusCode: 200,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      requestId: actor.requestId,
      metadata: { updatedFlags: input.features },
    });

    return this.getTenantFeatures(tenantId);
  }

  async publishNotice(input: NoticeInput, actor: ActorMeta): Promise<SerializedAuditLog> {
    // Record the publication and every school copy atomically so retries cannot
    // leave a partially notified set of schools when a schema is unavailable.
    return this.dbProvider().transaction(async tx => {
      const schools = await tx.select({ schema: tenants.schemaName }).from(tenants)
        .where(eq(tenants.status, 'active'));
      if (!schools.length) throw new BadRequestError('There are no active schools to notify.');
      for (const school of schools) {
        await tx.execute(sql`INSERT INTO ${sql.identifier(school.schema)}.announcements
          (title, body, category, target_audience, published_by_user_id)
          VALUES (${input.title}, ${input.message}, ${input.severity === 'critical' ? 'urgent' : 'general'}, 'all', ${actor.actorId})`);
      }
      const [event] = await tx.insert(globalAuditLogs).values({
        ...actor, action: 'platform.notice.published', resource: 'maintenance-notices',
        statusCode: 201, metadata: { ...input, schoolCount: schools.length },
      }).returning();
      return serializeAuditLog(event!);
    });
  }

  async listAuditLogs(query: ListAuditLogsQuery): Promise<PaginatedResult<SerializedAuditLog>> {
    const db = this.dbProvider();
    const conditions = [];

    if (query.tenantId) {
      conditions.push(eq(globalAuditLogs.tenantId, query.tenantId));
    }
    if (query.action) {
      conditions.push(ilike(globalAuditLogs.action, `%${query.action}%`));
    }
    if (query.actorRole) {
      conditions.push(eq(globalAuditLogs.actorRole, query.actorRole));
    }
    if (query.minStatusCode !== undefined) {
      conditions.push(gte(globalAuditLogs.statusCode, query.minStatusCode));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const offset = (query.page - 1) * query.limit;

    const [rows, totalRes] = await Promise.all([
      db
        .select()
        .from(globalAuditLogs)
        .where(whereClause)
        .orderBy(desc(globalAuditLogs.createdAt))
        .limit(query.limit)
        .offset(offset),
      db.select({ total: count() }).from(globalAuditLogs).where(whereClause),
    ]);

    const total = Number(totalRes[0]?.total ?? 0);
    return {
      items: rows.map(serializeAuditLog),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  }
}
