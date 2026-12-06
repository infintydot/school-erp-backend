import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toDto, toDtoList } from '../../src/lib/dto.js';

describe('Zero-Leak DTO serialization', () => {
  const teacherStudentDto = z.object({
    rollNumber: z.string(),
    fullName: z.string(),
    className: z.string(),
  });

  it('strips sensitive and hidden fields (passwordHash, feeBalance, internalId)', () => {
    const rawDbRow = {
      id: 'internal-uuid-123',
      rollNumber: '10A-04',
      fullName: 'Arjun Kumar',
      className: '10-A',
      passwordHash: '$2b$12$secret',
      feeBalance: 15000,
      parentPhone: '+919999999999',
    };

    const dto = toDto(teacherStudentDto, rawDbRow);

    expect(dto).toEqual({
      rollNumber: '10A-04',
      fullName: 'Arjun Kumar',
      className: '10-A',
    });
    expect(Object.keys(dto)).not.toContain('passwordHash');
    expect(Object.keys(dto)).not.toContain('feeBalance');
    expect(Object.keys(dto)).not.toContain('id');
  });

  it('serializes lists cleanly without leaking extra columns', () => {
    const rows = [
      { rollNumber: '10A-01', fullName: 'A', className: '10-A', feeDue: 500 },
      { rollNumber: '10A-02', fullName: 'B', className: '10-A', feeDue: 0 },
    ];

    const list = toDtoList(teacherStudentDto, rows);
    expect(list).toEqual([
      { rollNumber: '10A-01', fullName: 'A', className: '10-A' },
      { rollNumber: '10A-02', fullName: 'B', className: '10-A' },
    ]);
  });
});
