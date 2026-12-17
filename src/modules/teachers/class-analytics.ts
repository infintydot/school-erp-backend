import { and, asc, eq, inArray } from 'drizzle-orm';
import { examMarks, examSectionMarks, examSections, exams } from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';
import type { PerformanceBucket } from './bucketing.js';

export interface ClassAnalyticsSection {
  sectionId: string;
  label: string;
  /** Average of each student's percentage in this section. Null when no one has section marks. */
  averagePercentage: number | null;
  studentCount: number;
}

export interface ClassAnalyticsExam {
  examId: string;
  title: string;
  examType: string;
  examDate: string;
  maxMarks: number;
  /** Staff see drafts too; the flag tells them the marks are not published yet. */
  isDraft: boolean;
  enteredCount: number;
  absentCount: number;
  /** Average over students who appeared. Null when nobody appeared. */
  averagePercentage: number | null;
  buckets: Record<PerformanceBucket, number>;
  sections: ClassAnalyticsSection[];
}

export interface ClassAnalytics {
  classId: string;
  subjectId: string;
  /** Oldest first, so the list reads as a trend. */
  exams: ClassAnalyticsExam[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Class-wide results for one subject. The caller checks access first. */
export async function buildClassAnalytics(
  db: TenantDb,
  target: { classId: string; subjectId: string },
): Promise<ClassAnalytics> {
  const examRows = await db
    .select({
      id: exams.id,
      title: exams.title,
      examType: exams.examType,
      examDate: exams.examDate,
      maxMarks: exams.maxMarks,
      marksPublishedAt: exams.marksPublishedAt,
    })
    .from(exams)
    .where(and(eq(exams.classId, target.classId), eq(exams.subjectId, target.subjectId)))
    .orderBy(asc(exams.examDate));
  if (examRows.length === 0) return { ...target, exams: [] };

  const examIds = examRows.map((exam) => exam.id);
  const markRows = await db
    .select({
      id: examMarks.id,
      examId: examMarks.examId,
      percentage: examMarks.percentage,
      bucket: examMarks.bucket,
      isAbsent: examMarks.isAbsent,
    })
    .from(examMarks)
    .where(inArray(examMarks.examId, examIds));
  const sectionRows = await db
    .select({
      id: examSections.id,
      examId: examSections.examId,
      label: examSections.label,
      marksPerQuestion: examSections.marksPerQuestion,
      questionCount: examSections.questionCount,
    })
    .from(examSections)
    .where(inArray(examSections.examId, examIds))
    .orderBy(asc(examSections.position));
  const markIds = markRows.map((mark) => mark.id);
  const sectionMarkRows =
    markIds.length === 0
      ? []
      : await db
          .select({
            examMarkId: examSectionMarks.examMarkId,
            sectionId: examSectionMarks.sectionId,
            marksObtained: examSectionMarks.marksObtained,
          })
          .from(examSectionMarks)
          .where(inArray(examSectionMarks.examMarkId, markIds));

  // Map each mark to its exam so the section totals can be read per student.
  const examOfMark = new Map(markRows.map((mark) => [mark.id, mark.examId]));

  return {
    ...target,
    exams: examRows.map((exam) => {
      const marks = markRows.filter((mark) => mark.examId === exam.id);
      const appeared = marks.filter((mark) => !mark.isAbsent);
      const buckets: Record<PerformanceBucket, number> = { weak: 0, average: 0, good: 0, high: 0 };
      for (const mark of appeared) buckets[mark.bucket as PerformanceBucket] += 1;
      const sum = appeared.reduce((total, mark) => total + mark.percentage, 0);

      const sections = sectionRows
        .filter((section) => section.examId === exam.id)
        .map((section) => {
          const maxMarks = section.marksPerQuestion * section.questionCount;
          const scores = sectionMarkRows
            .filter((row) => row.sectionId === section.id && examOfMark.get(row.examMarkId) === exam.id)
            .map((row) => (row.marksObtained / maxMarks) * 100);
          const average = scores.length > 0 ? scores.reduce((t, s) => t + s, 0) / scores.length : null;
          return {
            sectionId: section.id,
            label: section.label,
            averagePercentage: average === null ? null : round2(average),
            studentCount: scores.length,
          };
        });

      return {
        examId: exam.id,
        title: exam.title,
        examType: exam.examType,
        examDate: exam.examDate,
        maxMarks: exam.maxMarks,
        isDraft: exam.marksPublishedAt === null,
        enteredCount: marks.length,
        absentCount: marks.length - appeared.length,
        averagePercentage: appeared.length > 0 ? round2(sum / appeared.length) : null,
        buckets,
        sections,
      };
    }),
  };
}
