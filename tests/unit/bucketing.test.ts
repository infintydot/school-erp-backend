import { describe, expect, it } from 'vitest';
import { computePercentageAndBucket } from '../../src/modules/teachers/bucketing.js';

describe('Smart Student Bucketing Engine', () => {
  it('classifies Weak (<40%), Average (40-89.99%), and High (>=90%) accurately', () => {
    expect(computePercentageAndBucket(0, 100)).toEqual({ percentage: 0, bucket: 'weak' });
    expect(computePercentageAndBucket(39.5, 100)).toEqual({ percentage: 39.5, bucket: 'weak' });
    expect(computePercentageAndBucket(40, 100)).toEqual({ percentage: 40, bucket: 'average' });
    expect(computePercentageAndBucket(89.9, 100)).toEqual({ percentage: 89.9, bucket: 'average' });
    expect(computePercentageAndBucket(90, 100)).toEqual({ percentage: 90, bucket: 'high' });
    expect(computePercentageAndBucket(46, 50)).toEqual({ percentage: 92, bucket: 'high' });
    expect(computePercentageAndBucket(19, 50)).toEqual({ percentage: 38, bucket: 'weak' });
  });

  it('rejects out-of-range marks and invalid maxMarks', () => {
    expect(() => computePercentageAndBucket(-1, 100)).toThrow();
    expect(() => computePercentageAndBucket(105, 100)).toThrow();
    expect(() => computePercentageAndBucket(10, 0)).toThrow();
  });
});
