import { describe, expect, it } from 'vitest';
import {
  bucketOf,
  bucketsIn,
  forecastAllowance,
  planBlocker,
  schoolAiStatus,
  usageWindow,
} from '../../src/modules/ai-usage/ai-usage.rules.js';

const TODAY = '2026-12-17';

describe('usage window', () => {
  it('counts today as one of the days', () => {
    const window = usageWindow('7d', TODAY, null);
    expect(window).toEqual({ from: '2026-12-11', to: TODAY, bucket: 'day' });
    expect(bucketsIn(window)).toHaveLength(7);
    expect(bucketsIn(usageWindow('30d', TODAY, null))).toHaveLength(30);
  });

  it('starts the contract range at the contract, and groups a long one by month', () => {
    const window = usageWindow('contract', TODAY, '2026-06-15');
    expect(window).toEqual({ from: '2026-06-15', to: TODAY, bucket: 'month' });
    expect(bucketsIn(window)).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(bucketOf('2026-06-30', window)).toBe('2026-06');
    expect(usageWindow('contract', TODAY, '2026-12-01').bucket).toBe('day');
  });

  it('crosses the year end', () => {
    const window = usageWindow('contract', '2027-02-10', '2026-10-01');
    expect(bucketsIn(window)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
  });

  it('covers the last year without a contract, and only today when the contract has not started', () => {
    expect(usageWindow('contract', TODAY, null).from).toBe('2025-12-18');
    expect(bucketsIn(usageWindow('contract', TODAY, '2027-01-01'))).toEqual([TODAY]);
  });
});

describe('allowance forecast', () => {
  const base = { recentDays: 30, today: TODAY, contractEnd: '2027-06-30' };

  it('gives the date the credits run out when that is before the contract ends', () => {
    expect(forecastAllowance({ ...base, creditsRemaining: 100, recentCredits: 300 })).toEqual({
      averagePerDay: 10,
      runsOutOn: '2026-12-27',
    });
  });

  it('gives no date when the allowance lasts to the end of the contract', () => {
    expect(forecastAllowance({ ...base, creditsRemaining: 10_000, recentCredits: 300 })?.runsOutOn).toBeNull();
  });

  it('makes no forecast without recent use or without credits left', () => {
    expect(forecastAllowance({ ...base, creditsRemaining: 100, recentCredits: 0 })).toBeNull();
    expect(forecastAllowance({ ...base, creditsRemaining: 0, recentCredits: 300 })).toBeNull();
  });
});

describe('school AI status', () => {
  const plan = {
    status: 'active',
    contractStart: '2026-06-01',
    contractEnd: '2027-05-31',
    creditAllowance: 100,
    creditsUsed: 10,
  };
  const ready = {
    schoolStatus: 'active',
    platformEnabled: true,
    schoolEnabled: true,
    hasKey: true,
    hasRates: true,
    planBlocker: null,
  };

  it('finds why a plan cannot pay for a call', () => {
    expect(planBlocker(plan, TODAY)).toBeNull();
    expect(planBlocker(null, TODAY)).toBe('no_plan');
    expect(planBlocker({ ...plan, status: 'suspended' }, TODAY)).toBe('suspended');
    expect(planBlocker({ ...plan, contractStart: '2027-01-01' }, TODAY)).toBe('not_started');
    expect(planBlocker({ ...plan, contractEnd: '2026-12-16' }, TODAY)).toBe('expired');
    expect(planBlocker({ ...plan, contractEnd: TODAY }, TODAY)).toBeNull();
    expect(planBlocker({ ...plan, creditsUsed: 100 }, TODAY)).toBe('exhausted');
  });

  it('is live only when nothing blocks it, and reports the first blocker otherwise', () => {
    expect(schoolAiStatus(ready)).toBe('live');
    expect(schoolAiStatus({ ...ready, schoolStatus: 'suspended', platformEnabled: false })).toBe('school_inactive');
    expect(schoolAiStatus({ ...ready, platformEnabled: false, schoolEnabled: false })).toBe('platform_off');
    expect(schoolAiStatus({ ...ready, schoolEnabled: false, hasKey: false })).toBe('school_off');
    expect(schoolAiStatus({ ...ready, hasKey: false, hasRates: false })).toBe('no_key');
    expect(schoolAiStatus({ ...ready, hasRates: false, planBlocker: 'no_plan' })).toBe('no_rates');
    expect(schoolAiStatus({ ...ready, planBlocker: 'exhausted' })).toBe('exhausted');
  });
});
