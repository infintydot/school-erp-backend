import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import {
  academicYears,
  examMarks,
  examSectionMarks,
  examSections,
  exams,
  studentSubjectGoals,
  subjectTeacherAssignments,
  subjects,
} from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import {
  analyseSubjectGoal,
  targetHint,
  type GoalExam,
  type GoalExamSection,
  type SubjectGoalAnalysis,
} from './goal-engine.js';

export interface SubjectGoalItem {
  subjectId: string;
  subjectName: string;
  targetPercentage: number | null;
  setAt: string | null;
  analysis: SubjectGoalAnalysis;
}

export interface GoalsView {
  academicYear: { id: string; name: string } | null;
  subjects: SubjectGoalItem[];
}

interface GoalStudent {
  id: string;
  classId: string | null;
}

/** The school's current academic year. Falls back to the latest one if none is marked current. */
export async function currentAcademicYear(
  db: TenantDb,
): Promise<{ id: string; name: string } | null> {
  const [current] = await db
    .select({ id: academicYears.id, name: academicYears.name })
    .from(academicYears)
    .where(eq(academicYears.isCurrent, true))
    .limit(1);
  if (current) return current;

  const [latest] = await db
    .select({ id: academicYears.id, name: academicYears.name })
    .from(academicYears)
    .orderBy(desc(academicYears.startDate))
    .limit(1);
  return latest ?? null;
}

/** Subjects the student's class is taught this year. */
async function classSubjectIds(
  db: TenantDb,
  classId: string,
  academicYearId: string,
): Promise<string[]> {
  const rows = await db
    .select({ subjectId: subjectTeacherAssignments.subjectId })
    .from(subjectTeacherAssignments)
    .where(
      and(
        eq(subjectTeacherAssignments.classId, classId),
        eq(subjectTeacherAssignments.academicYearId, academicYearId),
      ),
    );
  return Array.from(new Set(rows.map((row) => row.subjectId)));
}

/**
 * The student's goals and guidance for every subject taught in their class this year.
 * Only published marks feed the analysis, and absent tests are skipped.
 */
export async function buildGoalsView(db: TenantDb, student: GoalStudent): Promise<GoalsView> {
  const year = await currentAcademicYear(db);
  if (!year) return { academicYear: null, subjects: [] };

  const classIds = student.classId ? await classSubjectIds(db, student.classId, year.id) : [];

  const goalRows = await db
    .select()
    .from(studentSubjectGoals)
    .where(
      and(
        eq(studentSubjectGoals.studentId, student.id),
        eq(studentSubjectGoals.academicYearId, year.id),
      ),
    );

  const markRows = await db
    .select({
      markId: examMarks.id,
      subjectId: exams.subjectId,
      examDate: exams.examDate,
      maxMarks: exams.maxMarks,
      percentage: examMarks.percentage,
      isAbsent: examMarks.isAbsent,
    })
    .from(examMarks)
    .innerJoin(exams, eq(examMarks.examId, exams.id))
    .where(
      and(
        eq(examMarks.studentId, student.id),
        eq(exams.academicYearId, year.id),
        isNotNull(exams.marksPublishedAt),
      ),
    );

  const markIds = markRows.map((row) => row.markId);
  const sectionRows =
    markIds.length === 0
      ? []
      : await db
          .select({
            markId: examSectionMarks.examMarkId,
            label: examSections.label,
            marksPerQuestion: examSections.marksPerQuestion,
            questionCount: examSections.questionCount,
            marksObtained: examSectionMarks.marksObtained,
          })
          .from(examSectionMarks)
          .innerJoin(examSections, eq(examSectionMarks.sectionId, examSections.id))
          .where(inArray(examSectionMarks.examMarkId, markIds));

  const sectionsByMark = new Map<string, GoalExamSection[]>();
  for (const row of sectionRows) {
    const list = sectionsByMark.get(row.markId) ?? [];
    list.push({
      label: row.label,
      marksPerQuestion: row.marksPerQuestion,
      questionCount: row.questionCount,
      marksObtained: row.marksObtained,
    });
    sectionsByMark.set(row.markId, list);
  }

  const examsBySubject = new Map<string, GoalExam[]>();
  for (const row of markRows) {
    const list = examsBySubject.get(row.subjectId) ?? [];
    list.push({
      examDate: row.examDate,
      maxMarks: row.maxMarks,
      percentage: row.percentage,
      isAbsent: row.isAbsent,
      sections: sectionsByMark.get(row.markId) ?? [],
    });
    examsBySubject.set(row.subjectId, list);
  }

  const subjectIds = new Set<string>([
    ...classIds,
    ...goalRows.map((goal) => goal.subjectId),
    ...markRows.map((mark) => mark.subjectId),
  ]);
  const names = subjectIds.size
    ? await db
        .select({ id: subjects.id, name: subjects.name })
        .from(subjects)
        .where(inArray(subjects.id, Array.from(subjectIds)))
    : [];
  const nameOf = new Map(names.map((row) => [row.id, row.name]));

  const items: SubjectGoalItem[] = Array.from(subjectIds)
    .map((subjectId) => {
      const goal = goalRows.find((row) => row.subjectId === subjectId);
      return {
        subjectId,
        subjectName: nameOf.get(subjectId) ?? 'Subject',
        targetPercentage: goal?.targetPercentage ?? null,
        setAt: goal ? goal.updatedAt.toISOString() : null,
        analysis: analyseSubjectGoal(
          goal?.targetPercentage ?? null,
          examsBySubject.get(subjectId) ?? [],
        ),
      };
    })
    .sort((a, b) => a.subjectName.localeCompare(b.subjectName));

  return { academicYear: year, subjects: items };
}

/** Saves a target for a subject the student's class takes this year, and returns the new view. */
export async function saveSubjectGoal(
  db: TenantDb,
  student: GoalStudent,
  subjectId: string,
  targetPercentage: number,
  actorAuthUserId: string,
): Promise<{ subject: SubjectGoalItem; hint: string | null }> {
  const year = await currentAcademicYear(db);
  if (!year) throw new NotFoundError('No academic year is set up for this school');
  if (!student.classId || !(await classSubjectIds(db, student.classId, year.id)).includes(subjectId)) {
    throw new ForbiddenError('This subject is not taught in your class this year');
  }

  await db
    .insert(studentSubjectGoals)
    .values({
      studentId: student.id,
      subjectId,
      academicYearId: year.id,
      targetPercentage,
      setByAuthUserId: actorAuthUserId,
    })
    .onConflictDoUpdate({
      target: [
        studentSubjectGoals.studentId,
        studentSubjectGoals.subjectId,
        studentSubjectGoals.academicYearId,
      ],
      set: { targetPercentage, setByAuthUserId: actorAuthUserId, updatedAt: new Date() },
    });

  const view = await buildGoalsView(db, student);
  const subject = view.subjects.find((item) => item.subjectId === subjectId);
  if (!subject) throw new NotFoundError('Subject not found');
  return {
    subject,
    hint: targetHint(targetPercentage, subject.analysis.recentAveragePercentage),
  };
}

/** Removes a target. The subject stays in the list with its guidance. */
export async function deleteSubjectGoal(
  db: TenantDb,
  student: GoalStudent,
  subjectId: string,
): Promise<GoalsView> {
  const year = await currentAcademicYear(db);
  if (year) {
    await db
      .delete(studentSubjectGoals)
      .where(
        and(
          eq(studentSubjectGoals.studentId, student.id),
          eq(studentSubjectGoals.subjectId, subjectId),
          eq(studentSubjectGoals.academicYearId, year.id),
        ),
      );
  }
  return buildGoalsView(db, student);
}
