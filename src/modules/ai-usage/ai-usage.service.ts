import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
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
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import {
  creditsByBucket,
  inWindow,
  questionsByBucket,
  topTopics,
  usageBySubject,
  type SubjectUsage,
  type TopicCount,
} from './ai-usage.analytics.js';
import {
  getDailyLimit,
  listClassTeacherAi,
  listControlAudit,
  setClassAi,
  setClassLimit,
  setDailyLimit,
  setStudentAi,
} from './ai-controls.js';
import { planForecast, planView, type PlanView } from './ai-usage.owner.js';
import {
  bucketsIn,
  localDate,
  topN,
  usageWindow,
  type AllowanceForecast,
  type UsageRange,
  type UsageWindow,
} from './ai-usage.rules.js';
import type { AiUsageStore } from './ai-usage.store.js';

/** Topics shown beside a class or a student, and in the topic charts. */
const ROW_TOPICS = 3;
const CHART_TOPICS = 10;

function requireSchoolAdmin(actor: TeachersActor): void {
  if (!actor.effectiveRoles.includes('SCHOOL_ADMIN')) throw new ForbiddenError('Only the school admin can view this');
}

export interface TrendPoint {
  date: string;
  questions: number;
  credits: number;
}

export interface SchoolUsageClassRow {
  classId: string;
  className: string;
  aiEnabled: boolean;
  questions: number;
  askingStudents: number;
  credits: number;
  /** This class's part of the yearly allowance, counted from the contract start. Null without a plan. */
  allowancePercent: number | null;
  /** Credits this class may use in a contract year. Null when it only shares the school's credits. */
  creditLimit: number | null;
  /** Credits used since the contract started, whatever range is shown. Counts towards `creditLimit`. */
  contractCredits: number;
  topTopics: string[];
}

export interface SchoolUsageView {
  window: UsageWindow;
  plan: PlanView | null;
  forecast: AllowanceForecast | null;
  /** Questions each student may ask in a day. */
  dailyQuestionLimit: number;
  totals: {
    questions: number;
    credits: number;
    askingStudents: number;
    /** Credits with no class, such as a teacher's PDF upload. Included in `credits`. */
    unassignedCredits: number;
  };
  trend: TrendPoint[];
  classes: SchoolUsageClassRow[];
  subjects: SubjectUsage[];
  topics: TopicCount[];
}

export interface SchoolClassUsageView {
  classId: string;
  className: string;
  window: UsageWindow;
  totals: { questions: number; credits: number; askingStudents: number; students: number };
  trend: TrendPoint[];
  subjects: SubjectUsage[];
  topics: TopicCount[];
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

export interface TeacherSubjectUsageView {
  subjectName: string;
  window: UsageWindow;
  /** Every class the teacher teaches this subject in, also when the rest is filtered to one of them. */
  classes: Array<{ classId: string; className: string }>;
  totals: { questions: number; askingStudents: number; students: number };
  trend: Array<{ date: string; questions: number }>;
  topics: TopicCount[];
  students: TeacherStudentUsageRow[];
}

export interface TeacherStudentUsageView {
  studentId: string;
  fullName: string;
  className: string;
  window: UsageWindow;
  questions: number;
  trend: Array<{ date: string; questions: number }>;
  topics: TopicCount[];
}

/** What a school sees. Credits are shown to the school admin only; costs and prices are never included. */
export class AiUsageService {
  constructor(
    private readonly store: AiUsageStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async windowFor(tenant: TenantContext, range: UsageRange) {
    const today = localDate(this.now(), tenant.timezone);
    const plan = await this.store.getPlan(tenant.id);
    const contractStart = plan?.contractStart ?? null;
    return {
      today,
      plan,
      window: usageWindow(range, today, contractStart),
      contract: usageWindow('contract', today, contractStart),
    };
  }

  /** Only the window, without the plan when the range does not need it. */
  private async onlyWindow(tenant: TenantContext, range: UsageRange): Promise<UsageWindow> {
    if (range === 'contract') return (await this.windowFor(tenant, range)).window;
    return usageWindow(range, localDate(this.now(), tenant.timezone), null);
  }

  /** School admin: the allowance, and usage for the whole school and per class. */
  async schoolUsage(
    tenant: TenantContext,
    actor: TeachersActor,
    range: UsageRange = 'contract',
  ): Promise<SchoolUsageView> {
    requireSchoolAdmin(actor);
    const zone = tenant.timezone;
    const { today, plan, window, contract } = await this.windowFor(tenant, range);
    const usage = withTenantDb(tenant.schemaName, async (db) => {
      const asked = inWindow(aiDoubtLogs.createdAt, window, zone);
      const classQuery = db
        .select({ id: classes.id, gradeName: classes.gradeName, section: classes.section })
        .from(classes)
        .orderBy(asc(classes.gradeName), asc(classes.section));
      const controlQuery = db
        .select({
          classId: aiClassControls.classId,
          enabled: aiClassControls.aiEnabled,
          creditLimit: aiClassControls.creditLimit,
        })
        .from(aiClassControls);
      const questionQuery = db
        .select({
          classId: aiDoubtLogs.classId,
          questions: sql<number>`count(*)::int`,
          askingStudents: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int`,
        })
        .from(aiDoubtLogs)
        .where(asked)
        .groupBy(aiDoubtLogs.classId);
      const creditsIn = (range: UsageWindow) =>
        sql<number>`coalesce(sum(${aiUsageEvents.credits}) FILTER (WHERE ${inWindow(aiUsageEvents.createdAt, range, zone)}), 0)::int`;
      const creditQuery = db
        .select({ classId: aiUsageEvents.classId, credits: creditsIn(window), contractCredits: creditsIn(contract) })
        .from(aiUsageEvents)
        .groupBy(aiUsageEvents.classId);
      const topicQuery = db
        .select({ key: aiDoubtLogs.classId, topic: aiDoubtLogs.chapter, count: sql<number>`count(*)::int` })
        .from(aiDoubtLogs)
        .where(asked)
        .groupBy(aiDoubtLogs.classId, aiDoubtLogs.chapter);
      const overallQuery = db
        .select({
          questions: sql<number>`count(*)::int`,
          askingStudents: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int`,
        })
        .from(aiDoubtLogs)
        .where(asked);
      const [classRows, controls, questionRows, creditRows, topicRows, [overall], trend, bySubject, topics, dailyQuestionLimit] =
        await Promise.all([
          classQuery,
          controlQuery,
          questionQuery,
          creditQuery,
          topicQuery,
          overallQuery,
          usageTrend(db, window, zone),
          usageBySubject(db, window, zone),
          topTopics(db, window, zone, CHART_TOPICS),
          getDailyLimit(db),
        ]);

      const controlsByClass = new Map(controls.map((c) => [c.classId, c]));
      const questionsByClass = new Map(questionRows.map((r) => [r.classId, r]));
      const creditsByClass = new Map(creditRows.map((r) => [r.classId, r]));
      const topicsByClass = topicsByKey(topicRows);

      return {
        window,
        plan: plan ? planView(plan, today) : null,
        dailyQuestionLimit,
        totals: {
          questions: overall?.questions ?? 0,
          askingStudents: overall?.askingStudents ?? 0,
          credits: creditRows.reduce((sum, r) => sum + r.credits, 0),
          unassignedCredits: creditsByClass.get(null)?.credits ?? 0,
        },
        trend,
        classes: classRows.map((cls) => {
          const q = questionsByClass.get(cls.id);
          const c = creditsByClass.get(cls.id);
          return {
            classId: cls.id,
            className: `${cls.gradeName}-${cls.section}`,
            aiEnabled: controlsByClass.get(cls.id)?.enabled ?? true,
            questions: q?.questions ?? 0,
            askingStudents: q?.askingStudents ?? 0,
            credits: c?.credits ?? 0,
            allowancePercent:
              plan && plan.creditAllowance > 0
                ? Math.round(((c?.contractCredits ?? 0) / plan.creditAllowance) * 1000) / 10
                : null,
            creditLimit: controlsByClass.get(cls.id)?.creditLimit ?? null,
            contractCredits: c?.contractCredits ?? 0,
            topTopics: topN(topicsByClass.get(cls.id) ?? new Map(), ROW_TOPICS),
          };
        }),
        subjects: bySubject,
        topics,
      };
    });
    const [view, forecast] = await Promise.all([usage, planForecast(this.store, plan, today)]);
    return { ...view, forecast };
  }

  /** School admin: one class in detail. */
  async schoolClassUsage(
    tenant: TenantContext,
    actor: TeachersActor,
    classId: string,
    range: UsageRange = 'contract',
  ): Promise<SchoolClassUsageView> {
    requireSchoolAdmin(actor);
    const zone = tenant.timezone;
    const window = await this.onlyWindow(tenant, range);

    return withTenantDb(tenant.schemaName, async (db) => {
      const classQuery = db
        .select({ gradeName: classes.gradeName, section: classes.section })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      const filters = { questions: eq(aiDoubtLogs.classId, classId), credits: eq(aiUsageEvents.classId, classId) };
      const rollQuery = db
        .select({ n: sql<number>`count(*)::int` })
        .from(students)
        .where(and(eq(students.classId, classId), eq(students.status, 'active')));
      const askingQuery = db
        .select({ n: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int` })
        .from(aiDoubtLogs)
        .where(and(filters.questions, inWindow(aiDoubtLogs.createdAt, window, zone)));
      const [[cls], [roll], [asking], trend, bySubject, topics] = await Promise.all([
        classQuery,
        rollQuery,
        askingQuery,
        usageTrend(db, window, zone, filters),
        usageBySubject(db, window, zone, filters),
        topTopics(db, window, zone, CHART_TOPICS, filters.questions),
      ]);
      if (!cls) throw new NotFoundError('Class not found');
      return {
        classId,
        className: `${cls.gradeName}-${cls.section}`,
        window,
        totals: {
          questions: trend.reduce((sum, p) => sum + p.questions, 0),
          credits: trend.reduce((sum, p) => sum + p.credits, 0),
          askingStudents: asking?.n ?? 0,
          students: roll?.n ?? 0,
        },
        trend,
        subjects: bySubject,
        topics,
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

  async setDailyLimit(tenant: TenantContext, actor: TeachersActor, limit: number): Promise<void> {
    await withTenantDb(tenant.schemaName, (db) => setDailyLimit(db, actor, limit));
  }

  async setClassLimit(
    tenant: TenantContext,
    actor: TeachersActor,
    classId: string,
    creditLimit: number | null,
  ): Promise<void> {
    await withTenantDb(tenant.schemaName, (db) => setClassLimit(db, actor, { classId, creditLimit }));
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

  /** The switches a class teacher manages: their own class only. */
  async classTeacherAi(tenant: TenantContext, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, (db) => listClassTeacherAi(db, actor));
  }

  async audit(tenant: TenantContext, actor: TeachersActor) {
    return withTenantDb(tenant.schemaName, (db) => listControlAudit(db, actor));
  }

  /**
   * Subject teacher (their own classes for this subject) or school admin (every class for this subject).
   * Shows questions and topics. Credits are not included.
   */
  async teacherSubjectUsage(
    tenant: TenantContext,
    actor: TeachersActor,
    subjectId: string,
    options: { range?: UsageRange; classId?: string } = {},
  ): Promise<TeacherSubjectUsageView> {
    const zone = tenant.timezone;
    const window = await this.onlyWindow(tenant, options.range ?? 'contract');

    return withTenantDb(tenant.schemaName, async (db) => {
      const [subjectName, taught] = await Promise.all([
        loadSubjectName(db, subjectId),
        taughtClasses(db, actor, subjectId),
      ]);
      if (options.classId && !taught.some((c) => c.classId === options.classId)) {
        throw new ForbiddenError('You do not teach this subject in that class');
      }
      const shown = options.classId ? taught.filter((c) => c.classId === options.classId) : taught;
      const classIds = shown.map((c) => c.classId);
      if (classIds.length === 0) {
        return {
          subjectName,
          window,
          classes: [],
          totals: { questions: 0, askingStudents: 0, students: 0 },
          trend: bucketsIn(window).map((date) => ({ date, questions: 0 })),
          topics: [],
          students: [],
        };
      }

      const studentQuery = db
        .select({
          id: students.id,
          fullName: students.fullName,
          rollNumber: students.rollNumber,
          classId: students.classId,
        })
        .from(students)
        .where(and(inArray(students.classId, classIds), eq(students.status, 'active')))
        .orderBy(asc(students.fullName));
      const classControlQuery = db
        .select({ classId: aiClassControls.classId, enabled: aiClassControls.aiEnabled })
        .from(aiClassControls)
        .where(inArray(aiClassControls.classId, classIds));
      const studentControlQuery = db
        .select({ studentId: aiStudentControls.studentId, enabled: aiStudentControls.aiEnabled })
        .from(aiStudentControls)
        .where(eq(aiStudentControls.subjectId, subjectId));

      const taughtHere = and(eq(aiDoubtLogs.subjectId, subjectId), inArray(aiDoubtLogs.classId, classIds));
      const asked = and(taughtHere, inWindow(aiDoubtLogs.createdAt, window, zone));
      const questionQuery = db
        .select({
          studentId: aiDoubtLogs.studentId,
          questions: sql<number>`count(*)::int`,
          lastAskedAt: sql<Date | null>`max(${aiDoubtLogs.createdAt})`,
        })
        .from(aiDoubtLogs)
        .where(asked)
        .groupBy(aiDoubtLogs.studentId);
      const topicQuery = db
        .select({ key: aiDoubtLogs.studentId, topic: aiDoubtLogs.chapter, count: sql<number>`count(*)::int` })
        .from(aiDoubtLogs)
        .where(asked)
        .groupBy(aiDoubtLogs.studentId, aiDoubtLogs.chapter);
      const [studentRows, classControlRows, studentControlRows, questionRows, topicRows, trend, topics] =
        await Promise.all([
          studentQuery,
          classControlQuery,
          studentControlQuery,
          questionQuery,
          topicQuery,
          questionsByBucket(db, window, zone, taughtHere),
          topTopics(db, window, zone, CHART_TOPICS, taughtHere),
        ]);

      const classNames = new Map(shown.map((c) => [c.classId, c.className]));
      const classEnabled = new Map(classControlRows.map((c) => [c.classId, c.enabled]));
      const studentEnabled = new Map(studentControlRows.map((c) => [c.studentId, c.enabled]));
      const questionsByStudent = new Map(questionRows.map((r) => [r.studentId, r]));
      const topicsByStudent = topicsByKey(topicRows);

      return {
        subjectName,
        window,
        classes: taught,
        totals: {
          questions: questionRows.reduce((sum, r) => sum + r.questions, 0),
          askingStudents: questionRows.length,
          students: studentRows.length,
        },
        trend,
        topics,
        students: studentRows.map((s) => {
          const q = questionsByStudent.get(s.id);
          return {
            studentId: s.id,
            fullName: s.fullName,
            rollNumber: s.rollNumber,
            className: classNames.get(s.classId ?? '') ?? 'Unassigned',
            questions: q?.questions ?? 0,
            lastAskedAt: q?.lastAskedAt ? new Date(q.lastAskedAt).toISOString() : null,
            topTopics: topN(topicsByStudent.get(s.id) ?? new Map(), ROW_TOPICS),
            studentAiEnabled: studentEnabled.get(s.id) ?? true,
            classAiEnabled: classEnabled.get(s.classId ?? '') ?? true,
          };
        }),
      };
    });
  }

  /** One student's questions in a subject the teacher teaches them. */
  async teacherStudentUsage(
    tenant: TenantContext,
    actor: TeachersActor,
    subjectId: string,
    studentId: string,
    range: UsageRange = 'contract',
  ): Promise<TeacherStudentUsageView> {
    const zone = tenant.timezone;
    const window = await this.onlyWindow(tenant, range);

    return withTenantDb(tenant.schemaName, async (db) => {
      const studentQuery = db
        .select({ fullName: students.fullName, classId: students.classId })
        .from(students)
        .where(eq(students.id, studentId))
        .limit(1);
      const [, [student], taught] = await Promise.all([
        loadSubjectName(db, subjectId),
        studentQuery,
        taughtClasses(db, actor, subjectId),
      ]);
      if (!student) throw new NotFoundError('Student not found');
      const cls = taught.find((c) => c.classId === student.classId);
      if (!cls) throw new ForbiddenError('You can only see students in subjects you teach');

      const theirs = and(
        eq(aiDoubtLogs.subjectId, subjectId),
        eq(aiDoubtLogs.studentId, studentId),
        eq(aiDoubtLogs.classId, cls.classId),
      );
      const [trend, topics] = await Promise.all([
        questionsByBucket(db, window, zone, theirs),
        topTopics(db, window, zone, CHART_TOPICS, theirs),
      ]);
      return {
        studentId,
        fullName: student.fullName,
        className: cls.className,
        window,
        questions: trend.reduce((sum, p) => sum + p.questions, 0),
        trend,
        topics,
      };
    });
  }
}

async function usageTrend(
  db: TenantDb,
  window: UsageWindow,
  timeZone: string,
  filters: { questions?: SQL; credits?: SQL } = {},
): Promise<TrendPoint[]> {
  const [questions, credits] = await Promise.all([
    questionsByBucket(db, window, timeZone, filters.questions),
    creditsByBucket(db, window, timeZone, filters.credits),
  ]);
  return questions.map((point) => ({ ...point, credits: credits.get(point.date) ?? 0 }));
}

async function loadSubjectName(db: TenantDb, subjectId: string): Promise<string> {
  const [subject] = await db.select({ name: subjects.name }).from(subjects).where(eq(subjects.id, subjectId)).limit(1);
  if (!subject) throw new NotFoundError('Subject not found');
  return subject.name;
}

/** The classes this teacher teaches the subject in. The school admin gets every class that takes it. */
async function taughtClasses(
  db: TenantDb,
  actor: TeachersActor,
  subjectId: string,
): Promise<Array<{ classId: string; className: string }>> {
  const isAdmin = actor.effectiveRoles.includes('SCHOOL_ADMIN');
  const rows = await db
    .selectDistinct({ classId: classes.id, gradeName: classes.gradeName, section: classes.section })
    .from(subjectTeacherAssignments)
    .innerJoin(classes, eq(subjectTeacherAssignments.classId, classes.id))
    .innerJoin(staffProfiles, eq(subjectTeacherAssignments.staffId, staffProfiles.id))
    .where(
      and(
        eq(subjectTeacherAssignments.subjectId, subjectId),
        isAdmin ? undefined : eq(staffProfiles.authUserId, actor.userId),
      ),
    )
    .orderBy(asc(classes.gradeName), asc(classes.section));
  return rows.map((r) => ({ classId: r.classId, className: `${r.gradeName}-${r.section}` }));
}

/** Topic counts grouped by class or student. Rows without one are skipped. */
function topicsByKey(
  rows: Array<{ key: string | null; topic: string; count: number }>,
): Map<string, Map<string, number>> {
  const grouped = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.key) continue;
    const topics = grouped.get(row.key) ?? new Map<string, number>();
    topics.set(row.topic, row.count);
    grouped.set(row.key, topics);
  }
  return grouped;
}
