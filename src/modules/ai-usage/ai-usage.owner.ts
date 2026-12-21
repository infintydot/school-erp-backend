import { ConflictError, NotFoundError } from '../../lib/errors.js';
import type { AiSettingsService, AiSettingsView, SchoolAiSettingsView } from '../ai-doubts/ai-settings.service.js';
import {
  addDays,
  bucketOf,
  bucketsIn,
  daysBetween,
  FORECAST_DAYS,
  forecastAllowance,
  localDate,
  planBlocker,
  schoolAiStatus,
  splitPrice,
  usageWindow,
  type AllowanceForecast,
  type ModelRate,
  type SchoolAiStatus,
  type UsageRange,
  type UsageWindow,
} from './ai-usage.rules.js';
import type { AiPackage, AiPackageInput, AiUsageStore, PlanInput, SchoolPlan, SchoolSummaryRow, UsageSums } from './ai-usage.store.js';

/** The platform's reporting day. Each school's own pages use the school's timezone. */
const PLATFORM_TIMEZONE = 'Asia/Kolkata';
const NO_USAGE: UsageSums = { requests: 0, credits: 0, costInr: 0 };

export function planView(plan: SchoolPlan, today: string) {
  return {
    packageName: plan.packageName,
    creditAllowance: plan.creditAllowance,
    creditsUsed: plan.creditsUsed,
    creditsRemaining: Math.max(0, plan.creditAllowance - plan.creditsUsed),
    percentUsed: plan.creditAllowance > 0 ? Math.round((plan.creditsUsed / plan.creditAllowance) * 1000) / 10 : 0,
    contractStart: plan.contractStart,
    contractEnd: plan.contractEnd,
    status: plan.status,
    expired: plan.contractEnd < today,
  };
}

export type PlanView = ReturnType<typeof planView>;

/** Projects the allowance from the last 30 days of use. Null when the plan cannot be used or nothing was used. */
export async function planForecast(
  store: AiUsageStore,
  plan: SchoolPlan | null,
  today: string,
): Promise<AllowanceForecast | null> {
  if (!plan || planBlocker(plan, today)) return null;
  const recentStart = addDays(today, 1 - FORECAST_DAYS);
  const from = recentStart > plan.contractStart ? recentStart : plan.contractStart;
  const recent = await store.dailyUsage(plan.tenantId, from, today);
  return forecastAllowance({
    creditsRemaining: plan.creditAllowance - plan.creditsUsed,
    recentCredits: recent.reduce((sum, r) => sum + r.credits, 0),
    recentDays: daysBetween(from, today) + 1,
    today,
    contractEnd: plan.contractEnd,
  });
}

export interface OwnerSchoolRow {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  aiStatus: SchoolAiStatus;
  settings: SchoolAiSettingsView;
  plan:
    | (PlanView & {
        priceAmountInr: number;
        taxPercent: number;
        priceIncludesTax: boolean;
        netInr: number;
        taxInr: number;
        totalInr: number;
      })
    | null;
  /** Usage in the selected range. */
  period: UsageSums;
  /** Usage since the contract started. */
  contract: UsageSums;
  /** Net price minus the AI cost since the contract started, in INR. Null when there is no plan. */
  marginToDateInr: number | null;
}

export interface OwnerTrendPoint extends UsageSums {
  date: string;
}

export interface OwnerOverview {
  window: UsageWindow;
  platform: AiSettingsView;
  /** Models in use that have no price yet. AI stays blocked until they do. */
  missingRates: string[];
  rates: ModelRate[];
  packages: AiPackage[];
  totals: UsageSums & { schools: number; live: number };
  trend: OwnerTrendPoint[];
  schools: OwnerSchoolRow[];
}

export interface OwnerSchoolAnalytics {
  window: UsageWindow;
  school: OwnerSchoolRow;
  platform: AiSettingsView;
  missingRates: string[];
  packages: AiPackage[];
  forecast: AllowanceForecast | null;
  trend: OwnerTrendPoint[];
  byFeature: Array<UsageSums & { feature: string }>;
  byModel: Array<UsageSums & { model: string; inputTokens: number; outputTokens: number }>;
}

/** What the platform owner sees: prices, plans, cost and margin. None of this is sent to a school. */
export class AiOwnerService {
  constructor(
    private readonly store: AiUsageStore,
    private readonly settings: AiSettingsService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async overview(range: UsageRange = '30d'): Promise<OwnerOverview> {
    const today = localDate(this.now(), PLATFORM_TIMEZONE);
    const window = usageWindow(range, today, null);
    const [platform, schoolSettings, rates, packages, schools, daily, contractUsage] = await Promise.all([
      this.settings.getSettings(),
      this.settings.listSchoolSettings(),
      this.store.listRates(),
      this.store.listPackages(),
      this.store.listSchools(),
      this.store.dailyUsageAllSchools(window.from, window.to),
      this.store.contractUsageAllSchools(),
    ]);
    const missingRates = modelsWithoutRates(platform, rates);
    const periodBySchool = sumBy(daily, (row) => row.tenantId);
    const rows = schools.map((school) =>
      schoolRow({
        school,
        platform,
        settings: schoolSettings.get(school.tenantId) ?? defaultSchoolSettings(school.tenantId, platform),
        hasRates: missingRates.length === 0,
        today,
        period: periodBySchool.get(school.tenantId) ?? NO_USAGE,
        contract: contractUsage.get(school.tenantId) ?? NO_USAGE,
      }),
    );
    return {
      window,
      platform,
      missingRates,
      rates,
      packages,
      totals: {
        ...roundCost(total(daily)),
        schools: rows.length,
        live: rows.filter((row) => row.aiStatus === 'live').length,
      },
      trend: trendOf(daily, window),
      schools: rows,
    };
  }

  async school(tenantId: string, range: UsageRange = '30d'): Promise<OwnerSchoolAnalytics> {
    const today = localDate(this.now(), PLATFORM_TIMEZONE);
    const school = await this.findSchool(tenantId);
    const window = usageWindow(range, today, school.plan?.contractStart ?? null);
    const [platform, settings, rates, packages, daily, contractDaily, forecast] = await Promise.all([
      this.settings.getSettings(),
      this.settings.getSchoolSettings(tenantId),
      this.store.listRates(),
      this.store.listPackages(),
      this.store.dailyUsage(tenantId, window.from, window.to),
      this.store.dailyUsage(tenantId, school.plan?.contractStart ?? '1970-01-01', today),
      planForecast(this.store, school.plan, today),
    ]);
    const missingRates = modelsWithoutRates(platform, rates);
    const byCost = (a: UsageSums, b: UsageSums) => b.costInr - a.costInr || b.credits - a.credits;

    return {
      window,
      school: schoolRow({
        school,
        platform,
        settings,
        hasRates: missingRates.length === 0,
        today,
        period: total(daily),
        contract: total(contractDaily),
      }),
      platform,
      missingRates,
      packages,
      forecast,
      trend: trendOf(daily, window),
      byFeature: [...sumBy(daily, (row) => row.feature)]
        .sort((a, b) => byCost(a[1], b[1]))
        .map(([feature, sums]) => ({ feature, ...roundCost(sums) })),
      byModel: [...sumBy(daily, (row) => row.model)]
        .sort((a, b) => byCost(a[1], b[1]))
        .map(([model, sums]) => {
          const rows = daily.filter((row) => row.model === model);
          return {
            model,
            ...roundCost(sums),
            inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
            outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
          };
        }),
    };
  }

  async saveRate(model: string, rate: Omit<ModelRate, 'model'>, actorAuthUserId: string): Promise<ModelRate[]> {
    await this.store.saveRate({ model, ...rate }, actorAuthUserId);
    return this.store.listRates();
  }

  /** Adds a package, or changes one when an id is given. Schools that already have it keep what they bought. */
  async savePackage(id: string | null, input: AiPackageInput, actorAuthUserId: string): Promise<AiPackage[]> {
    const sameName = (await this.store.listPackages()).find((p) => p.name.toLowerCase() === input.name.toLowerCase());
    if (sameName && sameName.id !== id) throw new ConflictError('There is already a package with this name');
    await this.store.savePackage(id, input, actorAuthUserId);
    return this.store.listPackages();
  }

  async deletePackage(id: string): Promise<AiPackage[]> {
    await this.store.deletePackage(id);
    return this.store.listPackages();
  }

  async savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan> {
    await this.findSchool(tenantId);
    return this.store.savePlan(tenantId, input, actorAuthUserId);
  }

  private async findSchool(tenantId: string): Promise<SchoolSummaryRow> {
    const school = (await this.store.listSchools()).find((s) => s.tenantId === tenantId);
    if (!school) throw new NotFoundError('School not found');
    return school;
  }
}

function total(rows: UsageSums[]): UsageSums {
  return rows.reduce(
    (sum, row) => ({
      requests: sum.requests + row.requests,
      credits: sum.credits + row.credits,
      costInr: sum.costInr + row.costInr,
    }),
    NO_USAGE,
  );
}

function sumBy<T extends UsageSums>(rows: T[], keyOf: (row: T) => string): Map<string, UsageSums> {
  const groups = new Map<string, UsageSums>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, total([groups.get(key) ?? NO_USAGE, row]));
  }
  return groups;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Costs are summed at full precision and rounded only for the response. */
function roundCost(sums: UsageSums): UsageSums {
  return { ...sums, costInr: round2(sums.costInr) };
}

function trendOf(rows: Array<UsageSums & { usageDate: string }>, window: UsageWindow): OwnerTrendPoint[] {
  const byBucket = sumBy(rows, (row) => bucketOf(row.usageDate, window));
  return bucketsIn(window).map((date) => ({ date, ...roundCost(byBucket.get(date) ?? NO_USAGE) }));
}

function modelsWithoutRates(platform: AiSettingsView, rates: ModelRate[]): string[] {
  const priced = new Set(rates.map((r) => r.model));
  return [platform.chatModel].filter((model) => !priced.has(model));
}

/** A school the owner has not changed yet: AI is on, with the default key if there is one. */
function defaultSchoolSettings(tenantId: string, platform: AiSettingsView): SchoolAiSettingsView {
  return {
    tenantId,
    enabled: true,
    keySource: platform.apiKeyConfigured ? 'platform' : 'none',
    apiKeyConfigured: false,
    apiKeyHint: null,
    lastCheck: null,
    updatedAt: null,
  };
}

function schoolRow(input: {
  school: SchoolSummaryRow;
  platform: AiSettingsView;
  settings: SchoolAiSettingsView;
  hasRates: boolean;
  today: string;
  period: UsageSums;
  contract: UsageSums;
}): OwnerSchoolRow {
  const { school, settings } = input;
  const { plan } = school;
  const price = plan ? splitPrice(plan.priceAmountInr, plan.taxPercent, plan.priceIncludesTax) : null;
  return {
    tenantId: school.tenantId,
    slug: school.slug,
    name: school.name,
    status: school.status,
    aiStatus: schoolAiStatus({
      schoolStatus: school.status,
      platformEnabled: input.platform.enabled,
      schoolEnabled: settings.enabled,
      hasKey: settings.keySource !== 'none',
      hasRates: input.hasRates,
      planBlocker: planBlocker(plan, input.today),
    }),
    settings,
    plan:
      plan && price
        ? {
            ...planView(plan, input.today),
            priceAmountInr: plan.priceAmountInr,
            taxPercent: plan.taxPercent,
            priceIncludesTax: plan.priceIncludesTax,
            ...price,
          }
        : null,
    period: roundCost(input.period),
    contract: roundCost(input.contract),
    marginToDateInr: price ? round2(price.netInr - input.contract.costInr) : null,
  };
}
