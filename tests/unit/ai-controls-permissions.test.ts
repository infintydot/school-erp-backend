import { describe, expect, it } from 'vitest';
import { getEffectiveRoles, hasPermission } from '../../src/auth/roles.js';

describe('who may change AI help switches', () => {
  it('lets class teachers and the school admin through, but not a subject teacher', () => {
    expect(hasPermission(['CLASS_TEACHER'], 'ai_controls:manage', [])).toBe(true);
    expect(hasPermission(['SCHOOL_ADMIN'], 'ai_controls:manage', [])).toBe(true);
    expect(hasPermission(['SUBJECT_TEACHER'], 'ai_controls:manage', [])).toBe(false);
  });

  it('still lets a subject teacher read AI usage', () => {
    expect(hasPermission(['SUBJECT_TEACHER'], 'ai_usage:read', [])).toBe(true);
  });

  it('lets a class teacher who also teaches a subject through', () => {
    const roles = getEffectiveRoles('CLASS_TEACHER', ['SUBJECT_TEACHER']);
    expect(hasPermission(roles, 'ai_controls:manage', [])).toBe(true);
  });
});
