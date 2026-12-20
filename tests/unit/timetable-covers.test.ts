import { describe, expect, it } from 'vitest';
import { coverProblem, suggestCovers, type DayLesson, type DayTeacher } from '../../src/modules/timetable/timetable.covers.js';

const lesson = (over: Partial<DayLesson>): DayLesson => ({
  classId: 'A', className: '10-A', subjectId: 'sci', subjectName: 'Science', periodNumber: 1,
  startTime: '09:00', endTime: '09:45', roomNumber: null, staffId: 'sick', teacherName: 'Sick',
  reason: 'here', coverStaffId: null, coverName: null, ...over,
});
const teacher = (staffId: string, over: Partial<DayTeacher> = {}): DayTeacher => ({
  staffId, name: staffId, available: true, subjectIds: [], classIds: [], coversThisMonth: 0, ...over,
});
const missing = lesson({ reason: 'leave' });
const names = (day: DayLesson[], teachers: DayTeacher[]) => suggestCovers(missing, day, teachers).map((c) => c.staffId);

describe('cover suggestions', () => {
  it('ranks same subject, then the class, then the lightest day, then the fewest covers', () => {
    const later = lesson({ classId: 'B', staffId: 'busier', startTime: '11:00', endTime: '11:45' });
    expect(
      names([missing, later], [
        teacher('busier'),
        teacher('covered-often', { coversThisMonth: 3 }),
        teacher('fresh'),
        teacher('knows-class', { classIds: ['A'] }),
        teacher('same-subject', { subjectIds: ['sci'] }),
      ]),
    ).toEqual(['same-subject', 'knows-class', 'fresh', 'covered-often', 'busier']);
  });

  it('leaves out teachers who are away, teaching, or already covering, by time and not by period number', () => {
    const overlapping = lesson({ classId: 'B', periodNumber: 2, staffId: 'teaching', startTime: '09:30', endTime: '10:15' });
    const covering = lesson({ classId: 'C', staffId: 'other-sick', reason: 'absent', coverStaffId: 'covering' });
    const nextLesson = lesson({ classId: 'D', periodNumber: 1, staffId: 'next', startTime: '09:45', endTime: '10:30' });
    expect(
      names([missing, overlapping, covering, nextLesson], [
        teacher('sick'), teacher('away', { available: false }), teacher('teaching'), teacher('covering'), teacher('next'),
      ]),
    ).toEqual(['next']);
  });

  it('ignores a cover whose teacher is back', () => {
    const back = lesson({ classId: 'C', staffId: 'x', reason: 'here', coverStaffId: 'free' });
    expect(names([missing, back], [teacher('free')])).toEqual(['free']);
  });

  it('explains when the chosen teacher can no longer take the lesson', () => {
    const covered = lesson({ reason: 'leave', coverStaffId: 'maths', coverName: 'Maths' });
    const clash = lesson({ classId: 'B', className: '9-B', staffId: 'maths' });
    expect(coverProblem(covered, [covered], [teacher('maths')])).toBeNull();
    expect(coverProblem(covered, [covered, clash], [teacher('maths')])).toBe('maths has 9-B at this time');
    expect(coverProblem(covered, [covered], [teacher('maths', { available: false })])).toBe('Maths is not available that day');
  });
});
