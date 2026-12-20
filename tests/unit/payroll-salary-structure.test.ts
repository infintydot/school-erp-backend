import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import { payrollRuns, staffSalaryStructures } from '../../src/db/schemas/tenant.schema.js';
import { generatePayrollSchema } from '../../src/modules/operations/operations.schemas.js';
import { PgOperationsService } from '../../src/modules/operations/operations.service.js';

const STAFF_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_STAFF_ID = '22222222-2222-4222-8222-222222222222';

const state = vi.hoisted(() => ({
  structures: new Map<string, { esiPercentage: number; taxMinorUnits: number }>(),
  inserted: [] as Array<{ table: unknown; row: Record<string, unknown> }>,
}));

vi.mock('../../src/db/tenant/tenant-db.js', () => ({
  withTenantDb: async (_schema: string, callback: (db: unknown) => unknown) =>
    callback({
      select: () => ({
        from: (table: unknown) => ({
          where: (condition: SQL) => ({
            limit: async () => {
              expect(table).toBe(staffSalaryStructures);
              const query = new PgDialect().sqlToQuery(condition);
              expect(query.sql).toContain('"staff_id" = $1');
              const found = state.structures.get(String(query.params[0]));
              return found ? [found] : [];
            },
          }),
        }),
      }),
      insert: (table: unknown) => ({
        values: (row: Record<string, unknown>) => ({
          returning: async () => {
            state.inserted.push({ table, row });
            return [row];
          },
        }),
      }),
    }),
}));

const tenant = { schemaName: 'tenant_test', slug: 'test' } as TenantContext;

// ₹20,000 gross, 12% PF (₹2,400). Parsed by the real schema, so its defaults are covered too.
function generate(extra: Record<string, unknown> = {}) {
  return new PgOperationsService().generatePayroll(
    tenant,
    generatePayrollSchema.parse({
      staffId: STAFF_ID,
      payMonth: '2026-12',
      grossMinorUnits: 2_000_000,
      pfPercentage: 12,
      ...extra,
    }),
  );
}

describe('Payroll uses ESI and tax from the saved salary structure', () => {
  beforeEach(() => {
    state.structures.clear();
    state.inserted.length = 0;
  });

  it.each([
    { name: 'tax only', esiPercentage: 0, taxMinorUnits: 100_000, other: 100_000, net: 1_660_000 },
    { name: 'ESI only', esiPercentage: 0.75, taxMinorUnits: 0, other: 15_000, net: 1_745_000 },
    { name: 'both', esiPercentage: 0.75, taxMinorUnits: 100_000, other: 115_000, net: 1_645_000 },
    { name: 'neither', esiPercentage: 0, taxMinorUnits: 0, other: 0, net: 1_760_000 },
  ])('deducts $name', async ({ esiPercentage, taxMinorUnits, other, net }) => {
    state.structures.set(STAFF_ID, { esiPercentage, taxMinorUnits });

    await generate();

    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]!.table).toBe(payrollRuns);
    expect(state.inserted[0]!.row).toMatchObject({
      pfDeductionMinorUnits: 240_000,
      otherDeductionsMinorUnits: other,
      netMinorUnits: net,
    });
  });

  it('still works for staff without a saved structure, ignoring other staff', async () => {
    state.structures.set(OTHER_STAFF_ID, { esiPercentage: 5, taxMinorUnits: 500_000 });

    expect(await generate()).toMatchObject({ otherDeductionsMinorUnits: 0, netMinorUnits: 1_760_000 });
    expect(await generate({ otherDeductionsMinorUnits: 50_000 })).toMatchObject({
      otherDeductionsMinorUnits: 50_000,
      netMinorUnits: 1_710_000,
    });
  });

  it.each([
    { name: 'the same total', sent: 115_000, other: 115_000, net: 1_645_000 },
    { name: 'only part of it', sent: 100_000, other: 115_000, net: 1_645_000 },
    { name: 'a larger total', sent: 165_000, other: 165_000, net: 1_595_000 },
  ])('does not deduct twice when the caller sends $name', async ({ sent, other, net }) => {
    state.structures.set(STAFF_ID, { esiPercentage: 0.75, taxMinorUnits: 100_000 });

    expect(await generate({ otherDeductionsMinorUnits: sent })).toMatchObject({
      otherDeductionsMinorUnits: other,
      netMinorUnits: net,
    });
  });

  it('calculates ESI on full gross when there are unpaid leave days', async () => {
    state.structures.set(STAFF_ID, { esiPercentage: 0.75, taxMinorUnits: 0 });

    expect(await generate({ workingDays: 25, lopDays: 5 })).toMatchObject({
      lopDeductionMinorUnits: 400_000,
      otherDeductionsMinorUnits: 15_000,
      netMinorUnits: 1_345_000,
    });
  });

  it('saves nothing when unpaid leave exceeds working days', async () => {
    await expect(generate({ workingDays: 20, lopDays: 21 })).rejects.toThrow(/lopDays/);
    expect(state.inserted).toHaveLength(0);
  });
});
