import { z } from 'zod';

/** A target is a percentage of the total marks, for example 60 for "60 out of 100". */
export const goalTargetSchema = z.object({
  targetPercentage: z.number().int().min(0).max(100),
});

export type GoalTargetInput = z.infer<typeof goalTargetSchema>;
