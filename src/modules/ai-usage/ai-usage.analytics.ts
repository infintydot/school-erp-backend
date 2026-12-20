import { and, desc, eq, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { aiDoubtLogs, aiUsageEvents, subjects } from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { bucketsIn, type UsageWindow } from './ai-usage.rules.js';

/** Questions come from the doubt log and credits from the usage events, both inside the school's own schema. */

export interface TopicCount {
  topic: string;
  subjectName: string;
  questions: number;
  students: number;
}

export interface SubjectUsage {
  subjectId: string;
  subjectName: string;
  questions: number;
  credits: number;
}

/** True for rows inside the window, using the school's own midnight and not the server's. */
export function inWindow(column: AnyPgColumn, window: UsageWindow, timeZone: string): SQL {
  return sql`(${column} >= (${window.from}::date::timestamp AT TIME ZONE ${timeZone}::text)
    AND ${column} < ((${window.to}::date + 1)::timestamp AT TIME ZONE ${timeZone}::text))`;
}

function bucketExpression(column: AnyPgColumn, window: UsageWindow, timeZone: string): SQL<string> {
  const format = window.bucket === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
  return sql<string>`to_char(${column} AT TIME ZONE ${timeZone}::text, ${format}::text)`;
}

export async function questionsByBucket(
  db: TenantDb,
  window: UsageWindow,
  timeZone: string,
  filter?: SQL,
): Promise<Array<{ date: string; questions: number }>> {
  const rows = await db
    .select({
      bucket: bucketExpression(aiDoubtLogs.createdAt, window, timeZone),
      questions: sql<number>`count(*)::int`,
    })
    .from(aiDoubtLogs)
    .where(and(inWindow(aiDoubtLogs.createdAt, window, timeZone), filter))
    // Grouped by position: the bucket expression has parameters, which Postgres would not treat as equal.
    .groupBy(sql`1`);
  const counts = new Map(rows.map((r) => [r.bucket, r.questions]));
  return bucketsIn(window).map((date) => ({ date, questions: counts.get(date) ?? 0 }));
}

export async function creditsByBucket(
  db: TenantDb,
  window: UsageWindow,
  timeZone: string,
  filter?: SQL,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      bucket: bucketExpression(aiUsageEvents.createdAt, window, timeZone),
      credits: sql<number>`coalesce(sum(${aiUsageEvents.credits}), 0)::int`,
    })
    .from(aiUsageEvents)
    .where(and(inWindow(aiUsageEvents.createdAt, window, timeZone), filter))
    .groupBy(sql`1`);
  return new Map(rows.map((r) => [r.bucket, r.credits]));
}

/** The most asked topics, most questions first. */
export async function topTopics(
  db: TenantDb,
  window: UsageWindow,
  timeZone: string,
  limit: number,
  filter?: SQL,
): Promise<TopicCount[]> {
  return db
    .select({
      topic: aiDoubtLogs.chapter,
      subjectName: subjects.name,
      questions: sql<number>`count(*)::int`,
      students: sql<number>`count(distinct ${aiDoubtLogs.studentId})::int`,
    })
    .from(aiDoubtLogs)
    .innerJoin(subjects, eq(subjects.id, aiDoubtLogs.subjectId))
    .where(and(inWindow(aiDoubtLogs.createdAt, window, timeZone), filter))
    .groupBy(aiDoubtLogs.chapter, subjects.name)
    .orderBy(desc(sql`count(*)`), aiDoubtLogs.chapter)
    .limit(limit);
}

/** Questions and credits for each subject that was used, most credits first. */
export async function usageBySubject(
  db: TenantDb,
  window: UsageWindow,
  timeZone: string,
  filters: { questions?: SQL; credits?: SQL } = {},
): Promise<SubjectUsage[]> {
  const questionQuery = db
    .select({ subjectId: aiDoubtLogs.subjectId, questions: sql<number>`count(*)::int` })
    .from(aiDoubtLogs)
    .where(and(inWindow(aiDoubtLogs.createdAt, window, timeZone), filters.questions))
    .groupBy(aiDoubtLogs.subjectId);
  const creditQuery = db
    .select({
      subjectId: aiUsageEvents.subjectId,
      credits: sql<number>`coalesce(sum(${aiUsageEvents.credits}), 0)::int`,
    })
    .from(aiUsageEvents)
    .where(
      and(isNotNull(aiUsageEvents.subjectId), inWindow(aiUsageEvents.createdAt, window, timeZone), filters.credits),
    )
    .groupBy(aiUsageEvents.subjectId);
  const [questionRows, creditRows, names] = await Promise.all([
    questionQuery,
    creditQuery,
    db.select({ id: subjects.id, name: subjects.name }).from(subjects),
  ]);
  const questions = new Map(questionRows.map((r) => [r.subjectId, r.questions]));
  const credits = new Map(creditRows.map((r) => [r.subjectId, r.credits]));
  return names
    .map((s) => ({
      subjectId: s.id,
      subjectName: s.name,
      questions: questions.get(s.id) ?? 0,
      credits: credits.get(s.id) ?? 0,
    }))
    .filter((s) => s.questions > 0 || s.credits > 0)
    .sort((a, b) => b.credits - a.credits || a.subjectName.localeCompare(b.subjectName));
}
