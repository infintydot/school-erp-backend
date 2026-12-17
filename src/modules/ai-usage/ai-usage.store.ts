import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import { getSaasDb } from '../../db/client.js';
import { aiModelRates, aiUsageDaily, schoolAiPlans, tenants } from '../../db/schemas/saas.schema.js';
import type { ModelRate, ReserveFailure } from './ai-usage.rules.js';

export interface SchoolPlan {
  tenantId: string;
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
  getPlan(tenantId: string): Promise<SchoolPlan | null>;
  savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan>;
  listSchools(): Promise<SchoolSummaryRow[]>;
  /** Atomically adds credits to the school's counter if the allowance still covers them. */
  reserveCredits(tenantId: string, credits: number, today: string): Promise<ReserveResult>;
  /** Moves the counter by the difference between the reserved and actual credits. Never goes below zero. */
  adjustCredits(tenantId: string, delta: number): Promise<void>;
  addDailyUsage(delta: DailyUsageDelta): Promise<void>;
  dailyUsage(tenantId: string, from: string, to: string): Promise<DailyUsageRow[]>;
}

function classifyReserveFailure(plan: SchoolPlan | null, today: string): ReserveFailure {
  if (!plan) return 'no_plan';
  if (plan.status !== 'active') return 'suspended';
  if (today < plan.contractStart) return 'not_started';
  if (today > plan.contractEnd) return 'expired';
  return 'exhausted';
}

function toPlan(row: typeof schoolAiPlans.$inferSelect): SchoolPlan {
  return {
    tenantId: row.tenantId,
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

  async getPlan(tenantId: string): Promise<SchoolPlan | null> {
    const [row] = await getSaasDb().select().from(schoolAiPlans).where(eq(schoolAiPlans.tenantId, tenantId)).limit(1);
    return row ? toPlan(row) : null;
  }

  async savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan> {
    const values = {
      tenantId,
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
    // The credits counter is kept on a plan change, so the school's usage so far is not lost.
    const [row] = await getSaasDb()
      .insert(schoolAiPlans)
      .values(values)
      .onConflictDoUpdate({ target: schoolAiPlans.tenantId, set: values })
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
}

/** In-memory store with the same rules, used by the tests. */
export class MemoryAiUsageStore implements AiUsageStore {
  rates = new Map<string, ModelRate>();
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
  async getPlan(tenantId: string) {
    return this.plans.get(tenantId) ?? null;
  }
  async savePlan(tenantId: string, input: PlanInput) {
    const previous = this.plans.get(tenantId);
    const plan: SchoolPlan = {
      tenantId,
      ...input,
      creditsUsed: previous?.creditsUsed ?? 0,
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
}
