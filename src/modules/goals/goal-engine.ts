/**
 * Rule-based goal guidance. Pure functions: no database and no AI, so the advice is
 * free to run and easy to explain. Percentages are of each exam's total marks.
 */

/** How many recent scored tests the gap and the section analysis look at. */
export const RECENT_EXAM_WINDOW = 3;
/** A section at or above this accuracy is strong; below it there is room to gain. */
export const STRONG_ACCURACY = 80;
/** Strengths are called out from this accuracy. */
export const STRENGTH_ACCURACY = 85;
/** Targets this far above the recent average get a "big jump" hint. */
export const BIG_JUMP_POINTS = 30;

export interface GoalExamSection {
  label: string;
  marksPerQuestion: number;
  questionCount: number;
  marksObtained: number;
}

export interface GoalExam {
  examDate: string;
  maxMarks: number;
  percentage: number;
  isAbsent: boolean;
  /** Only sections that have marks for this student. */
  sections: GoalExamSection[];
}

export type GoalStatus = 'no_target' | 'no_marks' | 'in_progress' | 'achieved';

export interface SectionAccuracy {
  label: string;
  marksPerQuestion: number;
  /** Accuracy across the recent tests that had this section. */
  accuracyPercentage: number;
  /** Points a test score would gain if this section reached STRONG_ACCURACY. */
  liftPoints: number;
}

export interface SubjectGoalAnalysis {
  status: GoalStatus;
  targetPercentage: number | null;
  recentAveragePercentage: number | null;
  recentExamCount: number;
  /** Target minus recent average. Negative means the target is already beaten. */
  gapPoints: number | null;
  /** The next step between the recent average and the target. */
  milestonePercentage: number | null;
  /** Offered once the target is reached. */
  suggestedNextTarget: number | null;
  /** Every section, 1-marks first. */
  sections: SectionAccuracy[];
  /** Sections worth working on, easiest first. */
  recoveryPlan: SectionAccuracy[];
  guidance: string[];
}

const round1 = (value: number) => Math.round(value * 10) / 10;

function sectionsOf(recent: GoalExam[]): SectionAccuracy[] {
  const byLabel = new Map<
    string,
    { marksPerQuestion: number; obtained: number; possible: number; share: number; latestDate: string }
  >();

  for (const exam of recent) {
    for (const section of exam.sections) {
      const possible = section.marksPerQuestion * section.questionCount;
      const entry = byLabel.get(section.label) ?? {
        marksPerQuestion: section.marksPerQuestion,
        obtained: 0,
        possible: 0,
        share: 0,
        latestDate: '',
      };
      entry.obtained += section.marksObtained;
      entry.possible += possible;
      // The share of a test comes from the latest exam that had this section.
      if (exam.examDate >= entry.latestDate && exam.maxMarks > 0) {
        entry.share = (possible / exam.maxMarks) * 100;
        entry.latestDate = exam.examDate;
      }
      byLabel.set(section.label, entry);
    }
  }

  return Array.from(byLabel, ([label, entry]) => {
    const accuracy = entry.possible > 0 ? Math.round((entry.obtained / entry.possible) * 100) : 0;
    const lift = (Math.max(0, STRONG_ACCURACY - accuracy) / 100) * entry.share;
    return {
      label,
      marksPerQuestion: entry.marksPerQuestion,
      accuracyPercentage: accuracy,
      liftPoints: round1(lift),
    };
  }).sort((a, b) => a.marksPerQuestion - b.marksPerQuestion || a.label.localeCompare(b.label));
}

/** The rules: gap, milestone, section recovery plan, achievement and guidance text. */
export function analyseSubjectGoal(
  targetPercentage: number | null,
  exams: GoalExam[],
): SubjectGoalAnalysis {
  const recent = exams
    .filter((exam) => !exam.isAbsent)
    .sort((a, b) => b.examDate.localeCompare(a.examDate))
    .slice(0, RECENT_EXAM_WINDOW);

  const base = {
    targetPercentage,
    recentExamCount: recent.length,
    milestonePercentage: null as number | null,
    suggestedNextTarget: null as number | null,
    gapPoints: null as number | null,
    sections: [] as SectionAccuracy[],
    recoveryPlan: [] as SectionAccuracy[],
  };

  if (recent.length === 0) {
    const status: GoalStatus = targetPercentage === null ? 'no_target' : 'no_marks';
    return {
      ...base,
      status,
      recentAveragePercentage: null,
      guidance: [
        targetPercentage === null
          ? 'Set a target for this subject to see your gap and a step-by-step plan.'
          : `Target set at ${targetPercentage}%. Your plan appears after your first published test in this subject.`,
      ],
    };
  }

  const recentAverage = round1(
    recent.reduce((total, exam) => total + exam.percentage, 0) / recent.length,
  );
  const sections = sectionsOf(recent);
  const recoveryPlan = sections
    .filter((section) => section.accuracyPercentage < STRONG_ACCURACY && section.liftPoints > 0)
    .sort((a, b) => a.marksPerQuestion - b.marksPerQuestion || b.liftPoints - a.liftPoints);
  const strengths = sections.filter((section) => section.accuracyPercentage >= STRENGTH_ACCURACY);

  const common = { ...base, recentAveragePercentage: recentAverage, sections, recoveryPlan };

  if (targetPercentage === null) {
    return {
      ...common,
      status: 'no_target',
      guidance: [
        `Your recent average is ${recentAverage}%. Set a target to see the gap and a plan.`,
      ],
    };
  }

  const gap = round1(targetPercentage - recentAverage);

  if (recentAverage >= targetPercentage) {
    const suggested =
      targetPercentage >= 100
        ? null
        : Math.min(100, Math.max(targetPercentage + 5, Math.ceil((recentAverage + 10) / 5) * 5));
    return {
      ...common,
      status: 'achieved',
      gapPoints: gap,
      suggestedNextTarget: suggested,
      guidance: [
        `Target reached! Your recent average is ${recentAverage}% against a target of ${targetPercentage}%.`,
        suggested === null
          ? 'You are at the top of the scale. Keep it up!'
          : `Ready for more? Try a new target of ${suggested}%.`,
      ],
    };
  }

  // Milestones are the next multiple of 10 above the average, capped at the target.
  const milestone = Math.min(targetPercentage, (Math.floor(recentAverage / 10) + 1) * 10);
  const guidance = [
    `You need about ${gap} more points to reach ${targetPercentage}%. Your recent average is ${recentAverage}%.`,
  ];
  if (gap <= 5) guidance.push('You are close: only a few points away.');
  if (recoveryPlan[0]) {
    const first = recoveryPlan[0];
    guidance.push(
      `Start with ${first.label} questions: reaching ${STRONG_ACCURACY}% there adds about ${first.liftPoints} points to a test.`,
    );
  } else if (sections.length > 0) {
    guidance.push(
      `Every section is already at ${STRONG_ACCURACY}% or above. Keep the same consistency in every test.`,
    );
  }
  const strongest = strengths.sort((a, b) => b.accuracyPercentage - a.accuracyPercentage)[0];
  if (strongest) {
    guidance.push(`${strongest.label} is a strength (${strongest.accuracyPercentage}%).`);
  }

  return {
    ...common,
    status: 'in_progress',
    gapPoints: gap,
    milestonePercentage: milestone,
    guidance,
  };
}

/** A non-blocking hint shown when a student saves a target. */
export function targetHint(targetPercentage: number, recentAverage: number | null): string | null {
  if (recentAverage === null) return null;
  if (targetPercentage <= recentAverage) {
    return `Your recent average is ${recentAverage}%, so this target is already reached. Consider a higher one.`;
  }
  if (targetPercentage - recentAverage > BIG_JUMP_POINTS) {
    return 'That is a big jump. A smaller step is more realistic and easier to track.';
  }
  return null;
}
