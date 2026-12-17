import { describe, expect, it } from 'vitest';
import {
  analyseSubjectGoal,
  targetHint,
  type GoalExam,
} from '../../src/modules/goals/goal-engine.js';

/**
 * A 50-mark test: 1-Mark (10 questions, out of 10), 2-Mark (10 questions, out of 20),
 * 5-Mark (4 questions, out of 20). `marks` gives the marks scored in each section.
 */
function exam(examDate: string, marks: [number, number, number], isAbsent = false): GoalExam {
  const total = marks[0] + marks[1] + marks[2];
  return {
    examDate,
    maxMarks: 50,
    percentage: (total / 50) * 100,
    isAbsent,
    sections: [
      { label: '1-Mark', marksPerQuestion: 1, questionCount: 10, marksObtained: marks[0] },
      { label: '2-Mark', marksPerQuestion: 2, questionCount: 10, marksObtained: marks[1] },
      { label: '5-Mark', marksPerQuestion: 5, questionCount: 4, marksObtained: marks[2] },
    ],
  };
}

describe('goal engine', () => {
  it('asks for a target when none is set, but still reads the recent average', () => {
    const result = analyseSubjectGoal(null, [exam('2026-07-01', [8, 14, 13])]);
    expect(result.status).toBe('no_target');
    expect(result.recentAveragePercentage).toBe(70);
    expect(result.gapPoints).toBeNull();
    expect(result.guidance[0]).toMatch(/Set a target/);
  });

  it('waits for a published test before giving a plan', () => {
    const result = analyseSubjectGoal(60, []);
    expect(result.status).toBe('no_marks');
    expect(result.recentExamCount).toBe(0);
    expect(result.gapPoints).toBeNull();
  });

  it('works out the gap, the milestone and the easiest sections to recover', () => {
    // Each test is 21/50 = 42%: 1-Mark 80%, 2-Mark 35%, 5-Mark 30%.
    const exams = [
      exam('2026-07-01', [8, 7, 6]),
      exam('2026-08-01', [8, 7, 6]),
      exam('2026-09-01', [8, 7, 6]),
    ];
    const result = analyseSubjectGoal(60, exams);
    expect(result.status).toBe('in_progress');
    expect(result.recentAveragePercentage).toBe(42);
    expect(result.gapPoints).toBe(18);
    expect(result.milestonePercentage).toBe(50);
    // 1-Mark is already at 80%, so only 2-Mark and 5-Mark need work. 2-Mark comes first.
    expect(result.recoveryPlan.map((s) => s.label)).toEqual(['2-Mark', '5-Mark']);
    expect(result.recoveryPlan[0]).toMatchObject({ accuracyPercentage: 35, liftPoints: 18 });
    expect(result.recoveryPlan[1]).toMatchObject({ accuracyPercentage: 30, liftPoints: 20 });
    expect(result.guidance[1]).toBe(
      'Start with 2-Mark questions: reaching 80% there adds about 18 points to a test.',
    );
  });

  it('uses only the three most recent scored tests and skips absent ones', () => {
    const exams = [
      exam('2026-01-01', [0, 0, 0]),
      exam('2026-02-01', [10, 20, 20]),
      exam('2026-03-01', [10, 20, 20]),
      exam('2026-04-01', [10, 20, 20]),
      exam('2026-05-01', [0, 0, 0], true),
    ];
    const result = analyseSubjectGoal(80, exams);
    expect(result.recentExamCount).toBe(3);
    // The January zero and the absent May test are left out, so the average is 100%.
    expect(result.recentAveragePercentage).toBe(100);
  });

  it('caps the milestone at the target and steps to the next ten', () => {
    const at42 = [exam('2026-07-01', [8, 7, 6])];
    expect(analyseSubjectGoal(58, at42).milestonePercentage).toBe(50);
    expect(analyseSubjectGoal(45, at42).milestonePercentage).toBe(45);
    expect(analyseSubjectGoal(90, at42).milestonePercentage).toBe(50);
  });

  it('celebrates a reached target and suggests a new one that is 10 points higher', () => {
    // 31/50 = 62%. Against a 60 target: suggest 75, as in the spec.
    const result = analyseSubjectGoal(60, [exam('2026-07-01', [10, 11, 10])]);
    expect(result.recentAveragePercentage).toBe(62);
    expect(result.status).toBe('achieved');
    expect(result.suggestedNextTarget).toBe(75);
    expect(result.guidance[0]).toMatch(/Target reached/);
  });

  it('says a student is close when only a few points are left', () => {
    // 38/50 = 76%. Against 80 the gap is 4.
    const result = analyseSubjectGoal(80, [exam('2026-07-01', [10, 14, 14])]);
    expect(result.gapPoints).toBe(4);
    expect(result.guidance).toContain('You are close: only a few points away.');
  });

  it('gives a hint without blocking a target', () => {
    expect(targetHint(60, 70)).toMatch(/already reached/);
    expect(targetHint(100, 60)).toMatch(/big jump/);
    expect(targetHint(75, 70)).toBeNull();
    expect(targetHint(75, null)).toBeNull();
  });
});
