import { z } from 'zod';

const time24 = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 09:00');

export const bellScheduleSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    workingDays: z
      .array(z.number().int().min(1).max(6)) // 1=Mon .. 6=Sat
      .min(1, 'Choose at least one working day')
      .transform((days) => [...new Set(days)].sort()),
    periods: z
      .array(
        z.object({
          label: z.string().trim().max(40).default(''),
          startTime: time24,
          endTime: time24,
          isBreak: z.boolean(),
        }),
      )
      .min(1, 'Add at least one period')
      .max(20),
  })
  .superRefine(({ periods }, ctx) => {
    const sorted = [...periods].sort((a, b) => a.startTime.localeCompare(b.startTime));
    sorted.forEach((period, index) => {
      const next = sorted[index + 1];
      if (period.endTime <= period.startTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['periods'],
          message: `The period starting at ${period.startTime} must end after it starts`,
        });
      } else if (next && next.startTime < period.endTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['periods'],
          message: `The periods starting at ${period.startTime} and ${next.startTime} overlap`,
        });
      }
    });
    const teaching = periods.filter((p) => !p.isBreak).length;
    if (teaching === 0 || teaching > 12) {
      ctx.addIssue({ code: 'custom', path: ['periods'], message: 'Use 1 to 12 teaching periods, not counting breaks' });
    }
  });

export const classScheduleSchema = z.object({ scheduleId: z.string().uuid() });
export const roomSchema = z.object({ name: z.string().trim().min(1).max(24) });
export const weeklyPeriodsSchema = z.object({ weeklyPeriods: z.number().int().min(1).max(72).nullable() });
export const placeLessonSchema = z.object({
  subjectId: z.string().uuid(),
  roomNumber: z.string().trim().max(24).nullable().optional(),
});
export const cellSchema = z.object({
  day: z.coerce.number().int().min(1).max(6),
  period: z.coerce.number().int().min(1).max(12),
});
export const moveLessonSchema = z.object({ from: cellSchema, to: cellSchema });

/** Without a class: all classes of the current academic year. */
export const autofillPreviewSchema = z.object({ classId: z.string().uuid().optional() });
export const autofillSchema = z.object({
  lessons: z
    .array(cellSchema.extend({ classId: z.string().uuid(), subjectId: z.string().uuid() }))
    .min(1, 'There are no lessons to add')
    .max(20_000),
});

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a valid date')
  .refine((v) => {
    const parsed = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;
  }, 'Choose a valid date');

/** Without a date: today in the school's timezone. */
export const coverBoardQuerySchema = z.object({ date: isoDate.optional() });
export const coverTargetSchema = z.object({
  date: isoDate,
  classId: z.string().uuid(),
  periodNumber: z.coerce.number().int().min(1).max(12),
});
export const assignCoverSchema = coverTargetSchema.extend({ staffId: z.string().uuid() });

export type BellScheduleInput = z.infer<typeof bellScheduleSchema>;
export type AutofillLesson = z.infer<typeof autofillSchema>['lessons'][number];
export type PlaceLessonInput = z.infer<typeof placeLessonSchema>;

/** Orders the day by time and numbers the teaching periods 1, 2, 3. Breaks get no number. */
export function numberPeriods(periods: BellScheduleInput['periods']) {
  let count = 0;
  return [...periods]
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
    .map(({ isBreak, label, startTime, endTime }) => {
      const periodNumber = isBreak ? null : ++count;
      return { periodNumber, label: label || (isBreak ? 'Break' : `Period ${periodNumber}`), startTime, endTime };
    });
}
