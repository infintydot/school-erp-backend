import type { TokenUsage } from '../ai-doubts/ai-provider.js';

/**
 * Pure rules for AI usage. Credits are what a school's allowance counts in. Each model has a credit
 * weight per thousand input and output tokens, so the platform owner can change the AI provider's prices
 * without changing what a school has used.
 */

export type UsageFeature = 'chat' | 'embed' | 'pdf';

export interface ModelRate {
  model: string;
  kind: 'chat' | 'embedding';
  creditsPerThousandInput: number;
  creditsPerThousandOutput: number;
  pricePerMillionInputInr: number;
  pricePerMillionOutputInr: number;
}

export interface UsageCounts {
  inputTokens: number;
  outputTokens: number;
}

/** Credits for a call. Any non-empty call costs at least one credit. */
export function creditsFor(usage: UsageCounts, rate: ModelRate): number {
  const raw =
    (usage.inputTokens / 1000) * rate.creditsPerThousandInput +
    (usage.outputTokens / 1000) * rate.creditsPerThousandOutput;
  if (raw <= 0) return 0;
  return Math.max(1, Math.ceil(raw));
}

/** Platform cost of a call in INR, rounded to six decimals. */
export function costInrFor(usage: UsageCounts, rate: ModelRate): number {
  const cost =
    (usage.inputTokens * rate.pricePerMillionInputInr + usage.outputTokens * rate.pricePerMillionOutputInr) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/** Worst-case credits reserved before a call: the estimated input plus the full output allowance. */
export function estimateCredits(estimatedInputTokens: number, maxOutputTokens: number, rate: ModelRate): number {
  return creditsFor({ inputTokens: estimatedInputTokens, outputTokens: maxOutputTokens }, rate);
}

export function usageCounts(usage: TokenUsage): UsageCounts {
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
}

export type ReserveFailure = 'no_plan' | 'not_started' | 'expired' | 'suspended' | 'exhausted';

export function reserveFailureMessage(reason: ReserveFailure): string {
  switch (reason) {
    case 'no_plan':
      return 'AI help is not part of this school plan yet. Ask your school admin to contact the platform owner.';
    case 'not_started':
      return 'The AI help allowance for this school has not started yet.';
    case 'expired':
      return 'The AI help allowance for this school has ended for this contract year.';
    case 'suspended':
      return 'AI help is suspended for this school. Contact the platform owner.';
    case 'exhausted':
      return 'This school has used its AI help allowance for the year. AI help is paused until renewal.';
  }
}

/** Calendar date (YYYY-MM-DD) in the school's timezone, used for daily rollups. */
export function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Splits a plan price into net, tax and total. When the price already includes tax, the tax is backed out of it.
 * Otherwise tax is added on top.
 */
export function splitPrice(priceInr: number, taxPercent: number, includesTax: boolean) {
  if (includesTax) {
    const net = priceInr / (1 + taxPercent / 100);
    return { netInr: round2(net), taxInr: round2(priceInr - net), totalInr: round2(priceInr) };
  }
  const tax = (priceInr * taxPercent) / 100;
  return { netInr: round2(priceInr), taxInr: round2(tax), totalInr: round2(priceInr + tax) };
}

/** Top N items by count, most frequent first. Ties keep alphabetical order so results are stable. */
export function topN(counts: Map<string, number>, n: number): string[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([label]) => label);
}

/** Time ranges the analytics pages offer. `contract` runs from the contract start to today. */
export const USAGE_RANGES = ['7d', '30d', '90d', 'contract'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

const RANGE_DAYS: Record<Exclude<UsageRange, 'contract'>, number> = { '7d': 7, '30d': 30, '90d': 90 };
const DEFAULT_CONTRACT_DAYS = 365;
/** Longer windows are grouped by month, so a chart never has to draw hundreds of points. */
const MAX_DAILY_POINTS = 92;

export interface UsageWindow {
  /** First and last calendar dates, both included. */
  from: string;
  to: string;
  bucket: 'day' | 'month';
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Days from one date to another. The same date gives 0. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The dates a range covers. Without a contract, `contract` means the last 365 days. */
export function usageWindow(range: UsageRange, today: string, contractStart: string | null): UsageWindow {
  let from: string;
  if (range === 'contract') {
    from = contractStart ?? addDays(today, 1 - DEFAULT_CONTRACT_DAYS);
    if (from > today) from = today;
  } else {
    from = addDays(today, 1 - RANGE_DAYS[range]);
  }
  return { from, to: today, bucket: daysBetween(from, today) + 1 > MAX_DAILY_POINTS ? 'month' : 'day' };
}

/** Every day (YYYY-MM-DD) or month (YYYY-MM) in the window, so days with no usage still show as zero. */
export function bucketsIn(window: UsageWindow): string[] {
  const buckets: string[] = [];
  if (window.bucket === 'day') {
    for (let day = window.from; day <= window.to; day = addDays(day, 1)) buckets.push(day);
    return buckets;
  }
  let [year, month] = window.from.split('-').map(Number) as [number, number];
  const last = window.to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    if (key > last) return buckets;
    buckets.push(key);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
}

/** The bucket a calendar date belongs to. */
export function bucketOf(date: string, window: UsageWindow): string {
  return window.bucket === 'month' ? date.slice(0, 7) : date;
}

/** Forecasts look at recent use only, so a quiet holiday month does not hide a busy term. */
export const FORECAST_DAYS = 30;

export interface AllowanceForecast {
  averagePerDay: number;
  /** The date the allowance runs out at the recent pace. Null when it lasts until the contract ends. */
  runsOutOn: string | null;
}

/** Null when there is no recent use to project from, or nothing left to project. */
export function forecastAllowance(input: {
  creditsRemaining: number;
  recentCredits: number;
  recentDays: number;
  today: string;
  contractEnd: string;
}): AllowanceForecast | null {
  if (input.recentCredits <= 0 || input.recentDays <= 0 || input.creditsRemaining <= 0) return null;
  const perDay = input.recentCredits / input.recentDays;
  const daysLeft = Math.floor(input.creditsRemaining / perDay);
  const daysToEnd = daysBetween(input.today, input.contractEnd);
  return {
    averagePerDay: Math.round(perDay * 10) / 10,
    runsOutOn: daysLeft < daysToEnd ? addDays(input.today, daysLeft) : null,
  };
}

/** Why a plan cannot pay for a call today. Null when it can. */
export function planBlocker(
  plan: { status: string; contractStart: string; contractEnd: string; creditAllowance: number; creditsUsed: number } | null,
  today: string,
): ReserveFailure | null {
  if (!plan) return 'no_plan';
  if (plan.status !== 'active') return 'suspended';
  if (today < plan.contractStart) return 'not_started';
  if (today > plan.contractEnd) return 'expired';
  return plan.creditsUsed >= plan.creditAllowance ? 'exhausted' : null;
}

/** The first thing that stops AI from working for a school, in the order a real call checks them. */
export type SchoolAiStatus = 'live' | 'school_inactive' | 'platform_off' | 'school_off' | 'no_key' | 'no_rates' | ReserveFailure;

export function schoolAiStatus(input: {
  schoolStatus: string;
  platformEnabled: boolean;
  schoolEnabled: boolean;
  hasKey: boolean;
  hasRates: boolean;
  planBlocker: ReserveFailure | null;
}): SchoolAiStatus {
  if (input.schoolStatus !== 'active') return 'school_inactive';
  if (!input.platformEnabled) return 'platform_off';
  if (!input.schoolEnabled) return 'school_off';
  if (!input.hasKey) return 'no_key';
  if (!input.hasRates) return 'no_rates';
  return input.planBlocker ?? 'live';
}
