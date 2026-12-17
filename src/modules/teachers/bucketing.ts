import { BadRequestError } from '../../lib/errors.js';

export type PerformanceBucket = 'weak' | 'average' | 'good' | 'high';
/** What is stored per student: absent students get no performance group. */
export type MarkBucket = PerformanceBucket | 'absent';

export interface BucketCalculation {
  percentage: number;
  bucket: PerformanceBucket;
}

/** Lowest percentage of each group. The only place score bands are defined on the server. */
export const BUCKET_MIN_PERCENTAGE = { average: 40, good: 66, high: 86 } as const;

/**
 * Smart Student Bucketing Engine:
 * - Weak:    below 40%
 * - Average: 40% to below 66%
 * - Good:    66% to below 86%
 * - High:    86% and above
 */
export function computePercentageAndBucket(
  marksObtained: number,
  maxMarks: number,
): BucketCalculation {
  if (maxMarks <= 0) {
    throw new BadRequestError('maxMarks must be greater than 0');
  }
  if (marksObtained < 0 || marksObtained > maxMarks) {
    throw new BadRequestError(`marksObtained (${marksObtained}) must be between 0 and ${maxMarks}`);
  }

  const percentage = Math.round((marksObtained / maxMarks) * 10000) / 100;
  let bucket: PerformanceBucket = 'weak';
  if (percentage >= BUCKET_MIN_PERCENTAGE.high) bucket = 'high';
  else if (percentage >= BUCKET_MIN_PERCENTAGE.good) bucket = 'good';
  else if (percentage >= BUCKET_MIN_PERCENTAGE.average) bucket = 'average';

  return { percentage, bucket };
}
