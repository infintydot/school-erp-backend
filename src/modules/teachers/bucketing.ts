import { BadRequestError } from '../../lib/errors.js';

export type PerformanceBucket = 'weak' | 'average' | 'high';

export interface BucketCalculation {
  percentage: number;
  bucket: PerformanceBucket;
}

/**
 * Smart Student Bucketing Engine (Tier 3B & Layer 4 AI Adaptive Learning trigger):
 * - Weak:    < 40%    (triggers AI Smart Notes: short keyword notes & bullet flowcharts)
 * - Average: 40%–89.99%
 * - High:    >= 90%   (triggers HOTS questions & advanced reference suggestions)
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
  const bucket: PerformanceBucket =
    percentage < 40 ? 'weak' : percentage >= 90 ? 'high' : 'average';

  return { percentage, bucket };
}
