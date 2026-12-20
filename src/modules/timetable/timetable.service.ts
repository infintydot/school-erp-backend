import { and, asc, eq, sql } from 'drizzle-orm';
import {
  bellPeriods,
  bellSchedules,
  classes,
  rooms,
  subjectTeacherAssignments,
} from '../../db/schemas/tenant.schema.js';
import { withTenantDb, type TenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { ConflictError, NotFoundError } from '../../lib/errors.js';
import { pgErrorCode } from '../../lib/pg-errors.js';
import { schoolToday } from '../homework/homework.service.js';
import type { TimetableActor } from './timetable.access.js';
import { applyAutofill, loadAutofill, previewAutofill, type AutofillPreview } from './timetable.autofill.js';
import {
  assertNoNewClashes,
  DAY_NAMES,
  deferClashRules,
  DRAFT,
  listClashes,
  LIVE,
  rethrowClash,
  type SlotTable,
  type TimetableClash,
} from './timetable.clashes.js';
import { assignCover, loadCoverBoard, removeCover, type CoverBoard, type CoverTarget } from './timetable.covers.js';
import {
  currentTable,
  discardDraft,
  loadBoard,
  loadDraftStatus,
  lockTimetable,
  moveLesson,
  placeLesson,
  publishDraft,
  removeLesson,
  type Cell,
  type DraftStatus,
  type TimetableBoard,
} from './timetable.draft.js';
import {
  numberPeriods,
  type AutofillLesson,
  type BellScheduleInput,
  type PlaceLessonInput,
} from './timetable.schemas.js';

export interface BellPeriodView {
  /** Null for breaks. */
  periodNumber: number | null;
  label: string;
  startTime: string;
  endTime: string;
}

export interface BellScheduleView {
  id: string;
  name: string;
  workingDays: number[];
  periods: BellPeriodView[];
  classIds: string[];
}

export interface TimetableSetup {
  schedules: BellScheduleView[];
  rooms: Array<{ id: string; name: string }>;
  /** Double bookings that still need fixing, in the draft if there is one. */
  clashes: TimetableClash[];
}

export interface TimetableService {
  getSetup(tenant: TenantContext): Promise<TimetableSetup>;
  createSchedule(tenant: TenantContext, input: BellScheduleInput): Promise<{ id: string }>;
  updateSchedule(tenant: TenantContext, scheduleId: string, input: BellScheduleInput): Promise<{ id: string }>;
  deleteSchedule(tenant: TenantContext, scheduleId: string): Promise<{ deleted: true; id: string }>;
  setClassSchedule(tenant: TenantContext, classId: string, scheduleId: string): Promise<{ id: string }>;
  createRoom(tenant: TenantContext, name: string): Promise<{ id: string; name: string }>;
  deleteRoom(tenant: TenantContext, roomId: string): Promise<{ deleted: true; id: string }>;
  setWeeklyPeriods(
    tenant: TenantContext,
    assignmentId: string,
    weeklyPeriods: number | null,
  ): Promise<{ id: string; weeklyPeriods: number | null }>;
  getBoard(tenant: TenantContext, classId: string): Promise<TimetableBoard>;
  getDraftStatus(tenant: TenantContext): Promise<DraftStatus>;
  placeLesson(
    tenant: TenantContext,
    classId: string,
    cell: Cell,
    input: PlaceLessonInput,
    actor: TimetableActor,
  ): Promise<void>;
  moveLesson(tenant: TenantContext, classId: string, from: Cell, to: Cell, actor: TimetableActor): Promise<void>;
  removeLesson(tenant: TenantContext, classId: string, cell: Cell, actor: TimetableActor): Promise<void>;
  publishDraft(tenant: TenantContext): Promise<void>;
  discardDraft(tenant: TenantContext): Promise<void>;
  previewAutofill(tenant: TenantContext, classId?: string): Promise<AutofillPreview>;
  applyAutofill(tenant: TenantContext, lessons: AutofillLesson[], actor: TimetableActor): Promise<void>;
  getCoverBoard(tenant: TenantContext, date?: string): Promise<CoverBoard>;
  assignCover(tenant: TenantContext, target: CoverTarget, staffId: string, actor: TimetableActor): Promise<void>;
  removeCover(tenant: TenantContext, target: CoverTarget): Promise<void>;
}

/** Gives the lessons of every class on this schedule, or of one class, the schedule's times. */
async function applyScheduleTimes(db: TenantDb, table: SlotTable, scheduleId: string, classId?: string): Promise<void> {
  const onSchedule = and(
    eq(classes.bellScheduleId, scheduleId),
    classId ? eq(classes.id, classId) : undefined,
  );
  const [orphan] = await db
    .select({
      grade: classes.gradeName,
      section: classes.section,
      day: table.dayOfWeek,
      period: table.periodNumber,
    })
    .from(table)
    .innerJoin(classes, eq(classes.id, table.classId))
    .innerJoin(bellSchedules, eq(bellSchedules.id, classes.bellScheduleId))
    .leftJoin(
      bellPeriods,
      and(eq(bellPeriods.scheduleId, bellSchedules.id), eq(bellPeriods.periodNumber, table.periodNumber)),
    )
    .where(
      and(
        onSchedule,
        sql`(${bellPeriods.id} IS NULL OR ${table.dayOfWeek} <> ALL (${bellSchedules.workingDays}))`,
      ),
    )
    .limit(1);
  if (orphan) {
    throw new ConflictError(
      `${orphan.grade}-${orphan.section} has a lesson on ${DAY_NAMES[orphan.day]}, period ${orphan.period}, ` +
        'which this bell schedule does not have. ' +
        (table === LIVE ? 'Remove that lesson and publish first.' : 'Remove that lesson first.'),
    );
  }

  await deferClashRules(db);
  await db
    .update(table)
    .set({ startTime: sql`${bellPeriods.startTime}`, endTime: sql`${bellPeriods.endTime}` })
    .from(classes)
    .innerJoin(bellPeriods, eq(bellPeriods.scheduleId, classes.bellScheduleId))
    .where(
      and(
        onSchedule,
        eq(table.classId, classes.id),
        eq(table.periodNumber, bellPeriods.periodNumber),
      ),
    );
  const affected = await db.select({ id: classes.id }).from(classes).where(onSchedule);
  await assertNoNewClashes(db, table, affected.map((c) => c.id));
}

async function savePeriods(db: TenantDb, scheduleId: string, periods: BellScheduleInput['periods']): Promise<void> {
  await db.delete(bellPeriods).where(eq(bellPeriods.scheduleId, scheduleId));
  await db.insert(bellPeriods).values(numberPeriods(periods).map((p) => ({ ...p, scheduleId })));
}

/** Turns a database refusal into a message for the user. */
function explain(err: unknown, messages: { duplicate?: string; inUse?: string }): never {
  const code = pgErrorCode(err);
  if (code === '23505' && messages.duplicate) throw new ConflictError(messages.duplicate);
  if (code === '23503' && messages.inUse) throw new ConflictError(messages.inUse);
  rethrowClash(err);
}

export class PgTimetableService implements TimetableService {
  async getSetup(tenant: TenantContext): Promise<TimetableSetup> {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [schedules, periods, classRows, roomRows, clashes] = await Promise.all([
        db.select().from(bellSchedules).orderBy(asc(bellSchedules.name)),
        db.select().from(bellPeriods).orderBy(asc(bellPeriods.startTime)),
        db.select({ id: classes.id, scheduleId: classes.bellScheduleId }).from(classes),
        db.select({ id: rooms.id, name: rooms.name }).from(rooms).orderBy(asc(rooms.name)),
        currentTable(db).then((table) => listClashes(db, table)),
      ]);
      return {
        schedules: schedules.map((schedule) => ({
          id: schedule.id,
          name: schedule.name,
          workingDays: schedule.workingDays,
          periods: periods
            .filter((p) => p.scheduleId === schedule.id)
            .map(({ periodNumber, label, startTime, endTime }) => ({ periodNumber, label, startTime, endTime })),
          classIds: classRows.filter((c) => c.scheduleId === schedule.id).map((c) => c.id),
        })),
        rooms: roomRows,
        clashes,
      };
    });
  }

  async createSchedule(tenant: TenantContext, input: BellScheduleInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(bellSchedules)
          .values({ name: input.name, workingDays: input.workingDays })
          .returning({ id: bellSchedules.id });
        await savePeriods(db, created!.id, input.periods);
        return created!;
      });
    } catch (err) {
      explain(err, { duplicate: `A bell schedule named "${input.name}" already exists` });
    }
  }

  async updateSchedule(tenant: TenantContext, scheduleId: string, input: BellScheduleInput) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        await lockTimetable(db);
        const [updated] = await db
          .update(bellSchedules)
          .set({ name: input.name, workingDays: input.workingDays, updatedAt: new Date() })
          .where(eq(bellSchedules.id, scheduleId))
          .returning({ id: bellSchedules.id });
        if (!updated) throw new NotFoundError('Bell schedule not found');
        await savePeriods(db, scheduleId, input.periods);
        for (const table of [LIVE, DRAFT]) await applyScheduleTimes(db, table, scheduleId);
        return updated;
      });
    } catch (err) {
      explain(err, { duplicate: `A bell schedule named "${input.name}" already exists` });
    }
  }

  async deleteSchedule(tenant: TenantContext, scheduleId: string) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [deleted] = await db
          .delete(bellSchedules)
          .where(eq(bellSchedules.id, scheduleId))
          .returning({ id: bellSchedules.id });
        if (!deleted) throw new NotFoundError('Bell schedule not found');
        return { deleted: true as const, id: deleted.id };
      });
    } catch (err) {
      explain(err, { inUse: 'Classes still follow this bell schedule. Move them to another schedule first.' });
    }
  }

  async setClassSchedule(tenant: TenantContext, classId: string, scheduleId: string) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        await lockTimetable(db);
        const [updated] = await db
          .update(classes)
          .set({ bellScheduleId: scheduleId, updatedAt: new Date() })
          .where(eq(classes.id, classId))
          .returning({ id: classes.id });
        if (!updated) throw new NotFoundError('Class not found');
        for (const table of [LIVE, DRAFT]) await applyScheduleTimes(db, table, scheduleId, classId);
        return updated;
      });
    } catch (err) {
      explain(err, { inUse: 'That bell schedule no longer exists. Reload and try again.' });
    }
  }

  async createRoom(tenant: TenantContext, name: string) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db.insert(rooms).values({ name }).returning({ id: rooms.id, name: rooms.name });
        return created!;
      });
    } catch (err) {
      explain(err, { duplicate: `Room "${name}" already exists` });
    }
  }

  async deleteRoom(tenant: TenantContext, roomId: string) {
    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [deleted] = await db.delete(rooms).where(eq(rooms.id, roomId)).returning({ id: rooms.id });
        if (!deleted) throw new NotFoundError('Room not found');
        return { deleted: true as const, id: deleted.id };
      });
    } catch (err) {
      explain(err, { inUse: 'Lessons still use this room. Move them first.' });
    }
  }

  async setWeeklyPeriods(tenant: TenantContext, assignmentId: string, weeklyPeriods: number | null) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [updated] = await db
        .update(subjectTeacherAssignments)
        .set({ weeklyPeriods })
        .where(eq(subjectTeacherAssignments.id, assignmentId))
        .returning({ id: subjectTeacherAssignments.id, weeklyPeriods: subjectTeacherAssignments.weeklyPeriods });
      if (!updated) throw new NotFoundError('Teacher assignment not found');
      return updated;
    });
  }

  async getBoard(tenant: TenantContext, classId: string) {
    return withTenantDb(tenant.schemaName, (db) => loadBoard(db, classId));
  }

  async getDraftStatus(tenant: TenantContext) {
    return withTenantDb(tenant.schemaName, loadDraftStatus);
  }

  async placeLesson(
    tenant: TenantContext,
    classId: string,
    cell: Cell,
    input: PlaceLessonInput,
    actor: TimetableActor,
  ) {
    await this.change(tenant, (db) => placeLesson(db, classId, cell, input, actor));
  }

  async moveLesson(tenant: TenantContext, classId: string, from: Cell, to: Cell, actor: TimetableActor) {
    await this.change(tenant, (db) => moveLesson(db, classId, from, to, actor));
  }

  async removeLesson(tenant: TenantContext, classId: string, cell: Cell, actor: TimetableActor) {
    await this.change(tenant, (db) => removeLesson(db, classId, cell, actor));
  }

  async publishDraft(tenant: TenantContext) {
    await this.change(tenant, publishDraft);
  }

  async discardDraft(tenant: TenantContext) {
    await this.change(tenant, discardDraft);
  }

  async previewAutofill(tenant: TenantContext, classId?: string) {
    // The calculation runs after the connection is given back.
    return previewAutofill(await withTenantDb(tenant.schemaName, (db) => loadAutofill(db, classId)));
  }

  async applyAutofill(tenant: TenantContext, lessons: AutofillLesson[], actor: TimetableActor) {
    await this.change(tenant, (db) => applyAutofill(db, lessons, actor));
  }

  async getCoverBoard(tenant: TenantContext, date?: string) {
    const today = schoolToday(tenant.timezone);
    return withTenantDb(tenant.schemaName, (db) => loadCoverBoard(db, date ?? today, today));
  }

  async assignCover(tenant: TenantContext, target: CoverTarget, staffId: string, actor: TimetableActor) {
    const today = schoolToday(tenant.timezone);
    await withTenantDb(tenant.schemaName, (db) => assignCover(db, target, staffId, today, actor));
  }

  async removeCover(tenant: TenantContext, target: CoverTarget) {
    const today = schoolToday(tenant.timezone);
    await withTenantDb(tenant.schemaName, (db) => removeCover(db, target, today));
  }

  private async change(tenant: TenantContext, action: (db: TenantDb) => Promise<void>) {
    try {
      await withTenantDb(tenant.schemaName, action);
    } catch (err) {
      rethrowClash(err);
    }
  }
}
