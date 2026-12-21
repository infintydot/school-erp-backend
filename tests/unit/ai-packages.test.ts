import { describe, expect, it } from 'vitest';
import { AiOwnerService } from '../../src/modules/ai-usage/ai-usage.owner.js';
import { packageSchema, planSchema } from '../../src/modules/ai-usage/ai-usage.schemas.js';
import { MemoryAiUsageStore } from '../../src/modules/ai-usage/ai-usage.store.js';

const small = {
  name: 'Small',
  maxUsers: 500,
  creditAllowance: 100_000,
  priceAmountInr: 12_000,
  taxPercent: 18,
  priceIncludesTax: true,
};

describe('AI packages', () => {
  const setup = () => {
    const store = new MemoryAiUsageStore();
    return new AiOwnerService(store, {} as never);
  };

  it('adds, changes and removes a package, smallest first', async () => {
    const owner = setup();
    await owner.savePackage(null, small, 'owner');
    const two = await owner.savePackage(null, { ...small, name: 'Starter', creditAllowance: 40_000 }, 'owner');
    expect(two.map((p) => p.name)).toEqual(['Starter', 'Small']);
    const id = two[1]!.id;
    const changed = await owner.savePackage(id, { ...small, priceAmountInr: 15_000 }, 'owner');
    expect(changed.find((p) => p.id === id)).toMatchObject({ name: 'Small', priceAmountInr: 15_000 });
    expect((await owner.deletePackage(id)).map((p) => p.name)).toEqual(['Starter']);
    await expect(owner.deletePackage(id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('refuses a second package with the same name', async () => {
    const owner = setup();
    await owner.savePackage(null, small, 'owner');
    await expect(owner.savePackage(null, { ...small, name: 'SMALL' }, 'owner')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('checks the numbers, and treats a plan without a package as its own', () => {
    expect(packageSchema.safeParse(small).success).toBe(true);
    expect(packageSchema.safeParse({ ...small, creditAllowance: 0 }).success).toBe(false);
    expect(packageSchema.safeParse({ ...small, name: ' ' }).success).toBe(false);
    const plan = { ...small, contractStart: '2026-01-01', contractEnd: '2026-12-31', status: 'active' };
    expect(planSchema.parse(plan).packageName).toBeNull();
  });
});
