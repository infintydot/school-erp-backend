import { describe, expect, it } from 'vitest';
import {
  costInrFor,
  creditsFor,
  estimateCredits,
  localDate,
  reserveFailureMessage,
  splitPrice,
  topN,
  type ModelRate,
  type ReserveFailure,
} from '../../src/modules/ai-usage/ai-usage.rules.js';

const chat: ModelRate = {
  model: 'gemini-2.5-flash',
  kind: 'chat',
  creditsPerThousandInput: 1,
  creditsPerThousandOutput: 4,
  pricePerMillionInputInr: 25,
  pricePerMillionOutputInr: 210,
};

describe('credits', () => {
  it('charges per thousand tokens, with input and output weighted separately', () => {
    expect(creditsFor({ inputTokens: 1000, outputTokens: 250 }, chat)).toBe(2);
  });

  it('rounds up, and charges at least one credit for any non-empty call', () => {
    expect(creditsFor({ inputTokens: 1, outputTokens: 0 }, chat)).toBe(1);
    expect(creditsFor({ inputTokens: 0, outputTokens: 0 }, chat)).toBe(0);
    expect(creditsFor({ inputTokens: 2100, outputTokens: 0 }, chat)).toBe(3);
  });

  it('reserves from the input estimate plus the full output allowance', () => {
    expect(estimateCredits(1000, 1000, chat)).toBe(creditsFor({ inputTokens: 1000, outputTokens: 1000 }, chat));
  });
});

describe('cost, dates and price', () => {
  it('prices a call in INR per million tokens', () => {
    expect(costInrFor({ inputTokens: 1_000_000, outputTokens: 0 }, chat)).toBe(25);
    expect(costInrFor({ inputTokens: 500, outputTokens: 500 }, chat)).toBeCloseTo(0.1175, 6);
  });

  it('uses the school timezone to decide which day a call belongs to', () => {
    expect(localDate(new Date('2026-12-17T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-18');
    expect(localDate(new Date('2026-12-17T20:00:00Z'), 'UTC')).toBe('2026-12-17');
  });

  it('backs tax out of a price that already includes it', () => {
    expect(splitPrice(118, 18, true)).toEqual({ netInr: 100, taxInr: 18, totalInr: 118 });
  });

  it('adds tax on top of a price that does not include it', () => {
    expect(splitPrice(100, 18, false)).toEqual({ netInr: 100, taxInr: 18, totalInr: 118 });
  });
});

describe('blocked reasons and ranking', () => {
  it('gives every blocked reason its own message', () => {
    const reasons: ReserveFailure[] = ['no_plan', 'not_started', 'expired', 'suspended', 'exhausted'];
    const messages = reasons.map((reason) => reserveFailureMessage(reason));
    expect(new Set(messages).size).toBe(reasons.length);
    expect(reserveFailureMessage('exhausted')).toContain('allowance');
  });

  it('ranks topics by count, then by name, and keeps the top N', () => {
    const counts = new Map([
      ['Chapter 9 Light', 3],
      ['Chapter 4 Laws of Motion', 3],
      ['Chapter 1', 5],
      ['Chapter 2', 1],
    ]);
    expect(topN(counts, 3)).toEqual(['Chapter 1', 'Chapter 4 Laws of Motion', 'Chapter 9 Light']);
  });
});
