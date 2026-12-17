import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  aiClassControls,
  aiDoubtLogs,
  aiStudentControls,
  aiUsageEvents,
  classes,
  staffProfiles,
  students,
  subjects,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import { listControlAudit, setClassAi, setStudentAi } from './ai-controls.js';
import { localDate, splitPrice, topN, type ModelRate } from './ai-usage.rules.js';
import type { AiUsageStore, PlanInput, SchoolPlan } from './ai-usage.store.js';

const DEFAULT_WINDOW_DAYS = 365;
const TOP_TOPICS = 3;
const SCHOOL_TIMEZONE = 'Asia/Kolkata';

function requireSchoolAdmin(actor: TeachersActor): void {
  if (!actor.effectiveRoles.includes('SCHOOL_ADMIN')) throw new ForbiddenError('Only the school admin can view this');
}

/** Start of the window for school usage: the contract start, or the last year when there is no plan. */
function windowStart(plan: SchoolPlan | null, now: Date): string {
  if (plan) return plan.contractStart;
  return new Date(now.getTime() - DEFAULT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function planView(plan: SchoolPlan, now: Date) {
  return {
    creditAllowance: plan.creditAllowance,
    creditsUsed: plan.creditsUsed,
    creditsRemaining: Math.max(0, plan.creditAllowance - plan.creditsUsed),
    percentUsed: plan.creditAllowance > 0 ? Math.round((plan.creditsUsed / plan.creditAllowance) * 1000) / 10 : 0,
    contractStart: plan.contractStart,
    contractEnd: plan.contractEnd,
    status: plan.status,
    expired: plan.contractEnd < localDate(now, SCHOOL_TIMEZONE),
  };
}

export interface SchoolUsageView {
  since: string;
  plan: ReturnType<typeof planView> | null;
  totals: { questions: number; credits: number; askingStudents: number };
  classes: Array<{
    classId: string;
    className: string;
    aiEnabled: boolean;
    questions: number;
    askingStudents: number;
    credits: number;
    topTopics: string[];
  }>;
}

export interface TeacherStudentUsageRow {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  className: string;
  questions: number;
  lastAskedAt: string | null;
  topTopics: string[];
  studentAiEnabled: boolean;
  classAiEnabled: boolean;
}

export interface OwnerSchoolRow {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  plan: (ReturnType<typeof planView> & {
    priceAmountInr: number;
    taxPercent: number;
    priceIncludesTax: boolean;
    netInr: number;
    taxInr: number;
    totalInr: number;
  }) | null;
  costToDateInr: number;
  requestsToDate: number;
  /** Net price minus the Gemini cost so far, in INR. Null when there is no plan. */
  marginToDateInr: number | null;
}

export class AiUsageService {
  constructor(
    private readonly store: AiUsageStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** School admin: allowance, plus usage and switches per class. Credits are shown; costs and prices are not. */
  async schoolUsage(tenant: TenantContext, actor: TeachersActor): Promise<SchoolUsageView> {
    requireSchoolAdmin(actor);
    const now = this.now();
    const plan = await this.store.getPlan(tenant.id);
    const since = windowStart(plan, now);

    return withTenantDb(tenant.schemaName, async (db) => {
      const classRows = await db
        .select({ id: classes.id, gradeName: classes.gradeName, section: classes.section })
        .from(classes)
        .orderBy(asc(classes.gradeName), asc(classes.section));
      const controls = await db
        .select({ classId: aiClassControls.classId, enabled: aiClassControls.aiEnabled })
        .from(aiClassControls);
      const questionRows = await db
        .select({
          classId: aiDoubtLogs.classId,
          questions: sql<number>`count(*)::int`,
          askingStudents: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int`,
        })
        .from(aiDoubtLogs)
        .where(gte(aiDoubtLogs.createdAt, sql`${since}::date`))
        .groupBy(aiDoubtLogs.classId);
      const creditRows = await db
        .select({
          classId: aiUsageEvents.classId,
          credits: sql<number>`coalesce(sum(${aiUsageEvents.credits}), 0)::int`,
        })
        .from(aiUsageEvents)
        .where(gte(aiUsageEvents.createdAt, sql`${since}::date`))
        .groupBy(aiUsageEvents.classId);
      const topicRows = await db
        .select({
          classId: aiDoubtLogs.classId,
          chapter: aiDoubtLogs.chapter,
          count: sql<number>`count(*)::int`,
        })
        .from(aiDoubtLogs)
        .where(gte(aiDoubtLogs.createdAt, sql`${since}::date`))
        .groupBy(aiDoubtLogs.classId, aiDoubtLogs.chapter);
      const [asking] = await db
        .select({ n: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int` })
        .from(aiDoubtLogs)
        .where(gte(aiDoubtLogs.createdAt, sql`${since}::date`));

      const enabledByClass = new Map(controls.map((c) => [c.classId, c.enabled]));
      const questionsByClass = new Map(questionRows.map((r) => [r.classId, r]));
      const creditsByClass = new Map(creditRows.map((r) => [r.classId, r.credits]));
      const topicsByClass = new Map<string, Map<string, number>>();
      for (const row of topicRows) {
        if (!row.classId || !row.chapter) continue;
        const topics = topicsByClass.get(row.classId) ?? new Map<string, number>();
        topics.set(row.chapter, row.count);
        topicsByClass.set(row.classId, topics);
      }

      const rows = classRows.map((cls) => {
        const q = questionsByClass.get(cls.id);
        return {
          classId: cls.id,
          className: `${cls.gradeName}-${cls.section}`,
          aiEnabled: enabledByClass.get(cls.id) ?? true,
          questions: q?.questions ?? 0,
          askingStudents: q?.askingStudents ?? 0,
          credits: creditsByClass.get(cls.id) ?? 0,
          topTopics: topN(topicsByClass.get(cls.id) ?? new Map(), TOP_TOPICS),
        };
      });

      return {
        since,
        plan: plan ? planView(plan, now) : null,
        totals: {
          questions: rows.reduce((sum, r) => sum + r.questions, 0),
          credits: rows.reduce((sum, r) => sum + r.credits, 0),
          askingStudents: asking?.n ?? 0,
        },
        classes: rows,
      };
    });
  }

  async setClass(
    tenant: TenantContext,
    actor: TeachersActor,
    classId: string,
    input: { enabled: boolean; reason?: string | null },
  ): Promise<void> {
    await withTenantDb(tenant.schemaName, (db) =>
      setClassAi(db, actor, { classId, enabled: input.enabled, reason: input.reason ?? null }),
    );
  }

  async setStudent(
    tenant: TenantContext,
    actor: TeachersActor,
    input: { studentId: string; subjectId: string; enabled: boolean; reason?: string | null },
  ): Promise<void> {
    await withTenantDb(tenant.schemaName, (db) =>
      setStudentAi(db, actor, {
        studentId: input.studentId,
        subjectId: input.subjectId,
        enabled: input.enabled,
        reason: input.reason ?? null,
      }),
    );
  }

  async audit(tenant: TenantContext, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, (db) => listControlAudit(db, actor));
  }

  /**
   * Subject teacher (their own classes for this subject) or school admin (every class for this subject).
   * Shows questions and top topics per student. Credits and costs are not shown here.
   */
  async teacherSubjectStudents(
    tenant: TenantContext,
    actor: TeachersActor,
    subjectId: string,
  ): Promise<{ subjectName: string; since: string; students: TeacherStudentUsageRow[] }> {
    const now = this.now();
    const since = windowStart(await this.store.getPlan(tenant.id), now);
    const isAdmin = actor.effectiveRoles.includes('SCHOOL_ADMIN');

    return withTenantDb(tenant.schemaName, async (db) => {
      const [subject] = await db.select({ name: subjects.name }).from(subjects).where(eq(subjects.id, subjectId)).limit(1);
      if (!subject) throw new NotFoundError('Subject not found');

      const assignments = await db
        .select({ classId: subjectTeacherAssignments.classId })
        .from(subjectTeacherAssignments)
        .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
        .where(
          and(
            eq(subjectTeacherAssignments.subjectId, subjectId),
            isAdmin ? undefined : eq(staffProfiles.authUserId, actor.userId),
          ),
        );
      const classIds = [...new Set(assignments.map((a) => a.classId))];
      if (classIds.length === 0) return { subjectName: subject.name, since, students: [] };

      const studentRows = await db
        .select({
          id: students.id,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          classId: students.classId,
        })
        .from(students)
        .where(and(inArray(students.classId, classIds), eq(students.status, 'active')))
        .orderBy(asc(students.fullName));
      const studentIds = studentRows.map((s) => s.id);

      const classNameRows = await db
        .select({ id: classes.id, gradeName: classes.gradeName, section: classes.section })
        .from(classes)
        .where(inArray(classes.id, classIds));
      const classControlRows = await db
        .select({ classId: aiClassControls.classId, enabled: aiClassControls.aiEnabled })
        .from(aiClassControls)
        .where(inArray(aiClassControls.classId, classIds));
      const studentControlRows =
        studentIds.length === 0
          ? []
          : await db
              .select({ studentId: aiStudentControls.studentId, enabled: aiStudentControls.aiEnabled })
              .from(aiStudentControls)
              .where(
                and(eq(aiStudentControls.subjectId, subjectId), inArray(aiStudentControls.studentId, studentIds)),
              );
      const questionRows = await db
        .select({
          studentId: aiDoubtLogs.studentId,
          questions: sql<number>`count(*)::int`,
          lastAskedAt: sql<Date | null>`max(${aiDoubtLogs.createdAt})`,
        })
        .from(aiDoubtLogs)
        .where(
          and(
            eq(aiDoubtLogs.subjectId, subjectId),
            inArray(aiDoubtLogs.classId, classIds),
            gte(aiDoubtLogs.createdAt, sql`${since}::date`),
          ),
        )
        .groupBy(aiDoubtLogs.studentId);
      const topicRows = await db
        .select({
          studentId: aiDoubtLogs.studentId,
          chapter: aiDoubtLogs.chapter,
          count: sql<number>`count(*)::int`,
        })
        .from(aiDoubtLogs)
        .where(
          and(
            eq(aiDoubtLogs.subjectId, subjectId),
            inArray(aiDoubtLogs.classId, classIds),
            gte(aiDoubtLogs.createdAt, sql`${since}::date`),
          ),
        )
        .groupBy(aiDoubtLogs.studentId, aiDoubtLogs.chapter);

      const classNames = new Map(classNameRows.map((c) => [c.id, `${c.gradeName}-${c.section}`]));
      const classEnabled = new Map(classControlRows.map((c) => [c.classId, c.enabled]));
      const studentEnabled = new Map(studentControlRows.map((c) => [c.studentId, c.enabled]));
      const questionsByStudent = new Map(questionRows.map((r) => [r.studentId, r]));
      const topicsByStudent = new Map<string, Map<string, number>>();
      for (const row of topicRows) {
        if (!row.studentId || !row.chapter) continue;
        const topics = topicsByStudent.get(row.studentId) ?? new Map<string, number>();
        topics.set(row.chapter, row.count);
        topicsByStudent.set(row.studentId, topics);
      }

      return {
        subjectName: subject.name,
        since,
        students: studentRows.map((s) => {
          const q = questionsByStudent.get(s.id);
          return {
            studentId: s.id,
            fullName: s.fullName,
            rollNumber: s.rollNumber,
            className: classNames.get(s.classId ?? '') ?? 'Unassigned',
            questions: q?.questions ?? 0,
            lastAskedAt: q?.lastAskedAt ? new Date(q.lastAskedAt).toISOString() : null,
            topTopics: topN(topicsByStudent.get(s.id) ?? new Map(), TOP_TOPICS),
            studentAiEnabled: studentEnabled.get(s.id) ?? true,
            classAiEnabled: classEnabled.get(s.classId ?? '') ?? true,
          };
        }),
      };
    });
  }

  /** Platform owner: rates, and every school with its plan, cost to date and margin. */
  async ownerOverview(): Promise<{ rates: ModelRate[]; schools: OwnerSchoolRow[] }> {
    const now = this.now();
    const today = localDate(now, SCHOOL_TIMEZONE);
    const [rates, schools] = await Promise.all([this.store.listRates(), this.store.listSchools()]);
    const rows = await Promise.all(
      schools.map(async (school): Promise<OwnerSchoolRow> => {
        const plan = school.plan;
        let costToDateInr = 0;
        let requestsToDate = 0;
        if (plan) {
          const daily = await this.store.dailyUsage(school.tenantId, plan.contractStart, today);
          costToDateInr = daily.reduce((sum, r) => sum + r.costInr, 0);
          requestsToDate = daily.reduce((sum, r) => sum + r.requests, 0);
        }
        const price = plan ? splitPrice(plan.priceAmountInr, plan.taxPercent, plan.priceIncludesTax) : null;
        return {
          tenantId: school.tenantId,
          slug: school.slug,
          name: school.name,
          status: school.status,
          plan:
            plan && price
              ? {
                  ...planView(plan, now),
                  priceAmountInr: plan.priceAmountInr,
                  taxPercent: plan.taxPercent,
                  priceIncludesTax: plan.priceIncludesTax,
                  netInr: price.netInr,
                  taxInr: price.taxInr,
                  totalInr: price.totalInr,
                }
              : null,
          costToDateInr: Math.round(costToDateInr * 100) / 100,
          requestsToDate,
          marginToDateInr: price ? Math.round((price.netInr - costToDateInr) * 100) / 100 : null,
        };
      }),
    );
    return { rates, schools: rows };
  }

  async saveRate(model: string, rate: Omit<ModelRate, 'model'>, actorAuthUserId: string): Promise<ModelRate[]> {
    await this.store.saveRate({ model, ...rate }, actorAuthUserId);
    return this.store.listRates();
  }

  async savePlan(tenantId: string, input: PlanInput, actorAuthUserId: string): Promise<SchoolPlan> {
    const schools = await this.store.listSchools();
    if (!schools.some((s) => s.tenantId === tenantId)) throw new NotFoundError('School not found');
    return this.store.savePlan(tenantId, input, actorAuthUserId);
  }

  async schoolDaily(tenantId: string, from: string, to: string) {
    return this.store.dailyUsage(tenantId, from, to);
  }
}
