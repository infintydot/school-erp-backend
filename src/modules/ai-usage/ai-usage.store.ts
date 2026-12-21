import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { getSaasDb } from '../../db/client.js';
import { NotFoundError } from '../../lib/errors.js';
import { aiModelRates, aiPackages, aiUsageDaily, schoolAiPlans, tenants } from '../../db/schemas/saas.schema.js';
import { planBlocker, type ModelRate, type ReserveFailure } from './ai-usage.rules.js';

export interface AiPackageInput {
  name: string;
  /** The school size this package is meant for. */
  maxUsers: number;
  creditAllowance: number;
  priceAmountInr: number;
  taxPercent: number;
  priceIncludesTax: boolean;
}

export interface AiPackage extends AiPackageInput {
  id: string;
}

export interface SchoolPlan {
  tenantId: string;
  /** Null for a plan with its own numbers. */
  packageName: string | null;
  creditAllowance: number;
  contractStart: string;
  contractEnd: string;
  priceAmountInr: number;
  taxPercent: number;
  priceIncludesTax: boolean;
  creditsUsed: number;
  status: 'active' | 'suspended';
  updatedAt: string;
}

export interface PlanInput {
  packageName: string | null;
  creditAllowance: number;
  contractStart: string;
  contractEnd: string;
  priceAmountInr: number;
  taxPercent: number;
  priceIncludesTax: boolean;
  status: 'active' | 'suspended';
}

export interface DailyUsageDelta {
  tenantId: string;
  usageDate: string;
  feature: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  credits: number;
  costInr: number;
}

export interface DailyUsageRow {
  usageDate: string;
  feature: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  credits: number;
  costInr: number;
}

export interface UsageSums {
  requests: number;
  credits: number;
  costInr: number;
}

export interface SchoolSummaryRow {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  plan: SchoolPlan | null;
}

export type ReserveResult = { ok: true } | { ok: false; reason: ReserveFailure };

/** Storage for rates, plans and daily totals. The Postgres version is used in the app; a memory version is used in tests. */
export interface AiUsageStore {
  getRate(model: string): Promise<ModelRate | null>;
  listRates(): Promise<ModelRate[]>;
  saveRate(rate: ModelRate, actorAuthUserId: string): Promise<void>;
  /** Smallest package first. */
  listPackages(): Promise<AiPackage[]>;
  /** Adds a package, or changes the one with this id. */
  savePackage(id: string | null, input: AiPackageInput, actorAuthUserId: string): Promise<void>;
  deletePackage(id: string): Promise<void>;
  getPlan(tenantId: string): Promise<SchoolPlan | null>;
  savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan>;
  listSchools(): Promise<SchoolSummaryRow[]>;
  /** Atomically adds credits to the school's counter if the allowance still covers them. */
  reserveCredits(tenantId: string, credits: number, today: string): Promise<ReserveResult>;
  /** Moves the counter by the difference between the reserved and actual credits. Never goes below zero. */
  adjustCredits(tenantId: string, delta: number): Promise<void>;
  addDailyUsage(delta: DailyUsageDelta): Promise<void>;
  dailyUsage(tenantId: string, from: string, to: string): Promise<DailyUsageRow[]>;
  /** One row per school and day, for every school. */
  dailyUsageAllSchools(from: string, to: string): Promise<Array<UsageSums & { tenantId: string; usageDate: string }>>;
  /** Totals per school since its contract started, or since the beginning when it has no plan. */
  contractUsageAllSchools(): Promise<Map<string, UsageSums>>;
}

function classifyReserveFailure(plan: SchoolPlan | null, today: string): ReserveFailure {
  // A plan that looks fine here still refused the reservation, so the remaining credits were too few.
  return planBlocker(plan, today) ?? 'exhausted';
}

function toPlan(row: typeof schoolAiPlans.$inferSelect): SchoolPlan {
  return {
    tenantId: row.tenantId,
    packageName: row.packageName,
    creditAllowance: row.creditAllowance,
    contractStart: row.contractStart,
    contractEnd: row.contractEnd,
    priceAmountInr: Number(row.priceAmountInr),
    taxPercent: Number(row.taxPercent),
    priceIncludesTax: row.priceIncludesTax,
    creditsUsed: row.creditsUsed,
    status: row.status as 'active' | 'suspended',
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRate(row: typeof aiModelRates.$inferSelect): ModelRate {
  return {
    model: row.model,
    kind: row.kind as 'chat' | 'embedding',
    creditsPerThousandInput: Number(row.creditsPerThousandInput),
    creditsPerThousandOutput: Number(row.creditsPerThousandOutput),
    pricePerMillionInputInr: Number(row.pricePerMillionInputInr),
    pricePerMillionOutputInr: Number(row.pricePerMillionOutputInr),
  };
}

const usageSums = {
  requests: sql<string>`sum(${aiUsageDaily.requests})`,
  credits: sql<string>`sum(${aiUsageDaily.credits})`,
  costInr: sql<string>`sum(${aiUsageDaily.costInr})`,
};

/** Postgres returns sums as text, so they are converted here. */
function toSums(row: { requests: string; credits: string; costInr: string }): UsageSums {
  return { requests: Number(row.requests), credits: Number(row.credits), costInr: Number(row.costInr) };
}

export class PgAiUsageStore implements AiUsageStore {
  async getRate(model: string): Promise<ModelRate | null> {
    const [row] = await getSaasDb().select().from(aiModelRates).where(eq(aiModelRates.model, model)).limit(1);
    return row ? toRate(row) : null;
  }

  async listRates(): Promise<ModelRate[]> {
    const rows = await getSaasDb().select().from(aiModelRates).orderBy(asc(aiModelRates.model));
    return rows.map(toRate);
  }

  async saveRate(rate: ModelRate, actorAuthUserId: string): Promise<void> {
    const values = {
      model: rate.model,
      kind: rate.kind,
      creditsPerThousandInput: String(rate.creditsPerThousandInput),
      creditsPerThousandOutput: String(rate.creditsPerThousandOutput),
      pricePerMillionInputInr: String(rate.pricePerMillionInputInr),
      pricePerMillionOutputInr: String(rate.pricePerMillionOutputInr),
      updatedByAuthUserId: actorAuthUserId,
      updatedAt: new Date(),
    };
    await getSaasDb().insert(aiModelRates).values(values).onConflictDoUpdate({ target: aiModelRates.model, set: values });
  }

  async listPackages(): Promise<AiPackage[]> {
    const rows = await getSaasDb().select().from(aiPackages).orderBy(asc(aiPackages.creditAllowance), asc(aiPackages.name));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      maxUsers: row.maxUsers,
      creditAllowance: row.creditAllowance,
      priceAmountInr: Number(row.priceAmountInr),
      taxPercent: Number(row.taxPercent),
      priceIncludesTax: row.priceIncludesTax,
    }));
  }

  async savePackage(id: string | null, input: AiPackageInput, actorAuthUserId: string): Promise<void> {
    const values = {
      name: input.name,
      maxUsers: input.maxUsers,
      creditAllowance: input.creditAllowance,
      priceAmountInr: String(input.priceAmountInr),
      taxPercent: String(input.taxPercent),
      priceIncludesTax: input.priceIncludesTax,
      updatedByAuthUserId: actorAuthUserId,
      updatedAt: new Date(),
    };
    if (id === null) {
      await getSaasDb().insert(aiPackages).values(values);
      return;
    }
    const changed = await getSaasDb().update(aiPackages).set(values).where(eq(aiPackages.id, id)).returning({ id: aiPackages.id });
    if (changed.length === 0) throw new NotFoundError('Package not found');
  }

  async deletePackage(id: string): Promise<void> {
    const removed = await getSaasDb().delete(aiPackages).where(eq(aiPackages.id, id)).returning({ id: aiPackages.id });
    if (removed.length === 0) throw new NotFoundError('Package not found');
  }

  async getPlan(tenantId: string): Promise<SchoolPlan | null> {
    const [row] = await getSaasDb().select().from(schoolAiPlans).where(eq(schoolAiPlans.tenantId, tenantId)).limit(1);
    return row ? toPlan(row) : null;
  }

  async savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan> {
    const values = {
      tenantId,
      packageName: input.packageName,
      creditAllowance: input.creditAllowance,
      contractStart: input.contractStart,
      contractEnd: input.contractEnd,
      priceAmountInr: String(input.priceAmountInr),
      taxPercent: String(input.taxPercent),
      priceIncludesTax: input.priceIncludesTax,
      status: input.status,
      updatedByAuthUserId: actorAuthUserId,
      updatedAt: new Date(),
    };
    // The same contract keeps its counter. A new start date is a new contract, so only usage from that date counts.
    const creditsUsed = sql`CASE
      WHEN ${schoolAiPlans.contractStart} = excluded.contract_start THEN ${schoolAiPlans.creditsUsed}
      ELSE (
        SELECT coalesce(sum(${aiUsageDaily.credits}), 0)::int FROM ${aiUsageDaily}
        WHERE ${aiUsageDaily.tenantId} = excluded.tenant_id AND ${aiUsageDaily.usageDate} >= excluded.contract_start
      )
    END`;
    const [row] = await getSaasDb()
      .insert(schoolAiPlans)
      .values(values)
      .onConflictDoUpdate({ target: schoolAiPlans.tenantId, set: { ...values, creditsUsed } })
      .returning();
    return toPlan(row!);
  }

  async listSchools(): Promise<SchoolSummaryRow[]> {
    const rows = await getSaasDb()
      .select({ tenant: tenants, plan: schoolAiPlans })
      .from(tenants)
      .leftJoin(schoolAiPlans, eq(schoolAiPlans.tenantId, tenants.id))
      .orderBy(asc(tenants.name));
    return rows.map((r) => ({
      tenantId: r.tenant.id,
      slug: r.tenant.slug,
      name: r.tenant.name,
      status: r.tenant.status,
      plan: r.plan ? toPlan(r.plan) : null,
    }));
  }

  async reserveCredits(tenantId: string, credits: number, today: string): Promise<ReserveResult> {
    const result = await getSaasDb().execute(sql`
      UPDATE saas_core.school_ai_plans
      SET credits_used = credits_used + ${credits}, updated_at = now()
      WHERE tenant_id = ${tenantId}
        AND status = 'active'
        AND contract_start <= ${today}::date
        AND contract_end >= ${today}::date
        AND credits_used + ${credits} <= credit_allowance
      RETURNING tenant_id
    `);
    if (result.rows.length > 0) return { ok: true };
    return { ok: false, reason: classifyReserveFailure(await this.getPlan(tenantId), today) };
  }

  async adjustCredits(tenantId: string, delta: number): Promise<void> {
    if (delta === 0) return;
    await getSaasDb().execute(sql`
      UPDATE saas_core.school_ai_plans
      SET credits_used = GREATEST(0, credits_used + ${delta}), updated_at = now()
      WHERE tenant_id = ${tenantId}
    `);
  }

  async addDailyUsage(delta: DailyUsageDelta): Promise<void> {
    await getSaasDb().execute(sql`
      INSERT INTO saas_core.ai_usage_daily
        (tenant_id, usage_date, feature, model, requests, input_tokens, output_tokens, credits, cost_inr)
      VALUES (${delta.tenantId}, ${delta.usageDate}::date, ${delta.feature}, ${delta.model}, 1,
              ${delta.inputTokens}, ${delta.outputTokens}, ${delta.credits}, ${delta.costInr})
      ON CONFLICT (tenant_id, usage_date, feature, model) DO UPDATE SET
        requests = saas_core.ai_usage_daily.requests + 1,
        input_tokens = saas_core.ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
        output_tokens = saas_core.ai_usage_daily.output_tokens + EXCLUDED.output_tokens,
        credits = saas_core.ai_usage_daily.credits + EXCLUDED.credits,
        cost_inr = saas_core.ai_usage_daily.cost_inr + EXCLUDED.cost_inr
    `);
  }

  async dailyUsage(tenantId: string, from: string, to: string): Promise<DailyUsageRow[]> {
    const rows = await getSaasDb()
      .select()
      .from(aiUsageDaily)
      .where(
        and(eq(aiUsageDaily.tenantId, tenantId), gte(aiUsageDaily.usageDate, from), lte(aiUsageDaily.usageDate, to)),
      )
      .orderBy(asc(aiUsageDaily.usageDate));
    return rows.map((r) => ({
      usageDate: r.usageDate,
      feature: r.feature,
      model: r.model,
      requests: r.requests,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      credits: r.credits,
      costInr: Number(r.costInr),
    }));
  }

  async dailyUsageAllSchools(from: string, to: string) {
    const rows = await getSaasDb()
      .select({ tenantId: aiUsageDaily.tenantId, usageDate: aiUsageDaily.usageDate, ...usageSums })
      .from(aiUsageDaily)
      .where(and(gte(aiUsageDaily.usageDate, from), lte(aiUsageDaily.usageDate, to)))
      .groupBy(aiUsageDaily.tenantId, aiUsageDaily.usageDate);
    return rows.map((r) => ({ tenantId: r.tenantId, usageDate: r.usageDate, ...toSums(r) }));
  }

  async contractUsageAllSchools() {
    const rows = await getSaasDb()
      .select({ tenantId: aiUsageDaily.tenantId, ...usageSums })
      .from(aiUsageDaily)
      .leftJoin(schoolAiPlans, eq(schoolAiPlans.tenantId, aiUsageDaily.tenantId))
      .where(or(isNull(schoolAiPlans.contractStart), gte(aiUsageDaily.usageDate, schoolAiPlans.contractStart)))
      .groupBy(aiUsageDaily.tenantId);
    return new Map(rows.map((r) => [r.tenantId, toSums(r)]));
  }
}

/** In-memory store with the same rules, used by the tests. */
export class MemoryAiUsageStore implements AiUsageStore {
  rates = new Map<string, ModelRate>();
  packages = new Map<string, AiPackage>();
  plans = new Map<string, SchoolPlan>();
  schools: Array<Omit<SchoolSummaryRow, 'plan'>> = [];
  daily: Array<DailyUsageRow & { tenantId: string }> = [];

  async getRate(model: string) {
    return this.rates.get(model) ?? null;
  }
  async listRates() {
    return [...this.rates.values()];
  }
  async saveRate(rate: ModelRate) {
    this.rates.set(rate.model, rate);
  }
  async listPackages() {
    return [...this.packages.values()].sort((a, b) => a.creditAllowance - b.creditAllowance || a.name.localeCompare(b.name));
  }
  async savePackage(id: string | null, input: AiPackageInput) {
    if (id !== null && !this.packages.has(id)) throw new NotFoundError('Package not found');
    const key = id ?? randomUUID();
    this.packages.set(key, { ...input, id: key });
  }
  async deletePackage(id: string) {
    if (!this.packages.delete(id)) throw new NotFoundError('Package not found');
  }
  async getPlan(tenantId: string) {
    return this.plans.get(tenantId) ?? null;
  }
  async savePlan(tenantId: string, input: PlanInput) {
    const previous = this.plans.get(tenantId);
    const plan: SchoolPlan = {
      tenantId,
      ...input,
      creditsUsed:
        previous?.contractStart === input.contractStart
          ? previous.creditsUsed
          : this.daily
              .filter((r) => r.tenantId === tenantId && r.usageDate >= input.contractStart)
              .reduce((sum, r) => sum + r.credits, 0),
      updatedAt: new Date().toISOString(),
    };
    this.plans.set(tenantId, plan);
    return plan;
  }
  async listSchools() {
    return this.schools.map((s) => ({ ...s, plan: this.plans.get(s.tenantId) ?? null }));
  }
  async reserveCredits(tenantId: string, credits: number, today: string): Promise<ReserveResult> {
    const plan = this.plans.get(tenantId) ?? null;
    if (
      plan &&
      plan.status === 'active' &&
      today >= plan.contractStart &&
      today <= plan.contractEnd &&
      plan.creditsUsed + credits <= plan.creditAllowance
    ) {
      plan.creditsUsed += credits;
      return { ok: true };
    }
    return { ok: false, reason: classifyReserveFailure(plan, today) };
  }
  async adjustCredits(tenantId: string, delta: number) {
    const plan = this.plans.get(tenantId);
    if (plan) plan.creditsUsed = Math.max(0, plan.creditsUsed + delta);
  }
  async addDailyUsage(delta: DailyUsageDelta) {
    const existing = this.daily.find(
      (r) =>
        r.tenantId === delta.tenantId &&
        r.usageDate === delta.usageDate &&
        r.feature === delta.feature &&
        r.model === delta.model,
    );
    if (existing) {
      existing.requests += 1;
      existing.inputTokens += delta.inputTokens;
      existing.outputTokens += delta.outputTokens;
      existing.credits += delta.credits;
      existing.costInr += delta.costInr;
      return;
    }
    this.daily.push({
      tenantId: delta.tenantId,
      usageDate: delta.usageDate,
      feature: delta.feature,
      model: delta.model,
      requests: 1,
      inputTokens: delta.inputTokens,
      outputTokens: delta.outputTokens,
      credits: delta.credits,
      costInr: delta.costInr,
    });
  }
  async dailyUsage(tenantId: string, from: string, to: string) {
    return this.daily
      .filter((r) => r.tenantId === tenantId && r.usageDate >= from && r.usageDate <= to)
      .map(({ tenantId: _ignored, ...row }) => row);
  }
  async dailyUsageAllSchools(from: string, to: string) {
    const rows = new Map<string, UsageSums & { tenantId: string; usageDate: string }>();
    for (const r of this.daily.filter((row) => row.usageDate >= from && row.usageDate <= to)) {
      const key = `${r.tenantId} ${r.usageDate}`;
      const sums = rows.get(key) ?? { tenantId: r.tenantId, usageDate: r.usageDate, requests: 0, credits: 0, costInr: 0 };
      sums.requests += r.requests;
      sums.credits += r.credits;
      sums.costInr += r.costInr;
      rows.set(key, sums);
    }
    return [...rows.values()];
  }
  async contractUsageAllSchools() {
    const totals = new Map<string, UsageSums>();
    for (const r of this.daily) {
      if (r.usageDate < (this.plans.get(r.tenantId)?.contractStart ?? '')) continue;
      const sums = totals.get(r.tenantId) ?? { requests: 0, credits: 0, costInr: 0 };
      sums.requests += r.requests;
      sums.credits += r.credits;
      sums.costInr += r.costInr;
      totals.set(r.tenantId, sums);
    }
    return totals;
  }
}
