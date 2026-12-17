import type { TokenUsage } from '../ai-doubts/ai-provider.js';

/**
 * Pure rules for AI usage. Credits are what a school's allowance counts in. Each model has a credit
 * weight per thousand input and output tokens, so the platform owner can change Google's prices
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
