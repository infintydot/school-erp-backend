import { describe, expect, it } from 'vitest';
import { computePercentageAndBucket } from '../../src/modules/teachers/bucketing.js';

describe('Smart Student Bucketing Engine', () => {
  it('classifies Weak (<40%), Average (<66%), Good (<86%) and High (86%+) accurately', () => {
    const bucketOf = (marks: number) => computePercentageAndBucket(marks, 100).bucket;
    expect([0, 39.99].map(bucketOf)).toEqual(['weak', 'weak']);
    expect([40, 65.99].map(bucketOf)).toEqual(['average', 'average']);
    expect([66, 85.99].map(bucketOf)).toEqual(['good', 'good']);
    expect([86, 100].map(bucketOf)).toEqual(['high', 'high']);
    expect(computePercentageAndBucket(46, 50)).toEqual({ percentage: 92, bucket: 'high' });
    expect(computePercentageAndBucket(19, 50)).toEqual({ percentage: 38, bucket: 'weak' });
  });

  it('rejects out-of-range marks and invalid maxMarks', () => {
    expect(() => computePercentageAndBucket(-1, 100)).toThrow();
    expect(() => computePercentageAndBucket(105, 100)).toThrow();
    expect(() => computePercentageAndBucket(10, 0)).toThrow();
  });
});
