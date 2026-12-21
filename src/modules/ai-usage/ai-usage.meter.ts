import { and, eq, sql } from 'drizzle-orm';
import { aiUsageEvents } from '../../db/schemas/tenant.schema.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError, ServiceUnavailableError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { TokenUsage } from '../ai-doubts/ai-provider.js';
import { inWindow } from './ai-usage.analytics.js';
import type { AiUsageStore } from './ai-usage.store.js';
import {
  costInrFor,
  creditsFor,
  estimateCredits,
  localDate,
  reserveFailureMessage,
  usageCounts,
  usageWindow,
  type UsageFeature,
} from './ai-usage.rules.js';

export const CLASS_LIMIT_REACHED =
  'Your class has used its AI help credits for the year. Ask your school to raise the limit.';

export interface MeteredCall<T> {
  tenant: TenantContext;
  feature: UsageFeature;
  model: string;
  attribution: {
    studentId?: string | null;
    classId?: string | null;
    subjectId?: string | null;
    actorAuthUserId?: string | null;
  };
  /** Input tokens estimated before the call. Used only to reserve credits. */
  estimatedInputTokens: number;
  /** Output allowance for the call. The reservation assumes the full allowance is used. */
  maxOutputTokens: number;
  call: () => Promise<{ value: T; usage: TokenUsage }>;
}

/**
 * Wraps every paid AI call. Credits are reserved before the call, so a school cannot overspend
 * with concurrent requests. The reservation is then corrected to the real usage and the event is recorded.
 */
export class AiUsageMeter {
  constructor(
    private readonly store: AiUsageStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Refuses a class that has used its own yearly limit. Counted from the recorded calls since the contract
   * started, so a new contract year starts at zero. Questions already being answered may go slightly over;
   * the school's allowance stays exact because `run` reserves from it.
   */
  async assertClassWithinLimit(tenant: TenantContext, classId: string, creditLimit: number | null): Promise<void> {
    if (creditLimit === null) return;
    const plan = await this.store.getPlan(tenant.id);
    const window = usageWindow('contract', localDate(this.now(), tenant.timezone), plan?.contractStart ?? null);
    const [row] = await withTenantDb(tenant.schemaName, (db) =>
      db
        .select({ used: sql<number>`coalesce(sum(${aiUsageEvents.credits}), 0)::int` })
        .from(aiUsageEvents)
        .where(and(eq(aiUsageEvents.classId, classId), inWindow(aiUsageEvents.createdAt, window, tenant.timezone))),
    );
    if ((row?.used ?? 0) >= creditLimit) throw new ForbiddenError(CLASS_LIMIT_REACHED);
  }

  async run<T>(input: MeteredCall<T>): Promise<T> {
    const rate = await this.store.getRate(input.model);
    if (!rate) {
      throw new ServiceUnavailableError('AI pricing is not set up for this model yet. The platform owner needs to add it.');
    }

    const today = localDate(this.now(), input.tenant.timezone);
    const reserved = estimateCredits(input.estimatedInputTokens, input.maxOutputTokens, rate);
    const reservation = await this.store.reserveCredits(input.tenant.id, reserved, today);
    if (!reservation.ok) throw new ForbiddenError(reserveFailureMessage(reservation.reason));

    let outcome: { value: T; usage: TokenUsage };
    try {
      outcome = await input.call();
    } catch (error) {
      // The call did not produce a billed answer, so the reservation is returned.
      await this.store.adjustCredits(input.tenant.id, -reserved);
      throw error;
    }

    const counts = usageCounts(outcome.usage);
    const credits = creditsFor(counts, rate);
    const costInr = costInrFor(counts, rate);
    await this.store.adjustCredits(input.tenant.id, credits - reserved);

    // Recording must not fail the student's answer, but a failed record is logged loudly so it can be reconciled.
    try {
      await withTenantDb(input.tenant.schemaName, (db) =>
        db.insert(aiUsageEvents).values({
          feature: input.feature,
          model: input.model,
          studentId: input.attribution.studentId ?? null,
          classId: input.attribution.classId ?? null,
          subjectId: input.attribution.subjectId ?? null,
          actorAuthUserId: input.attribution.actorAuthUserId ?? null,
          inputTokens: counts.inputTokens,
          outputTokens: counts.outputTokens,
          credits,
          costInr: String(costInr),
          estimated: outcome.usage.estimated,
        }),
      );
      await this.store.addDailyUsage({
        tenantId: input.tenant.id,
        usageDate: today,
        feature: input.feature,
        model: input.model,
        inputTokens: counts.inputTokens,
        outputTokens: counts.outputTokens,
        credits,
        costInr,
      });
    } catch (error) {
      logger.error(
        { err: error, tenantId: input.tenant.id, feature: input.feature, model: input.model, credits },
        'AI usage could not be recorded',
      );
    }
    return outcome.value;
  }
}
