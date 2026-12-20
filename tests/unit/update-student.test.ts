import { describe, expect, it } from 'vitest';
import { updateStudentSchema } from '../../src/modules/school-master/school-master.schemas.js';

describe('updateStudentSchema', () => {
  it('keeps every field the edit form can change', () => {
    const changes = {
      admissionNumber: 'ADM-2026-010',
      rollNumber: null,
      dateOfBirth: '2014-05-14',
      gender: 'female',
      status: 'transferred',
    };
    expect(updateStudentSchema.parse(changes)).toEqual(changes);
  });

  it('does not let the admission number be emptied', () => {
    expect(updateStudentSchema.safeParse({ admissionNumber: null }).success).toBe(false);
  });
});
