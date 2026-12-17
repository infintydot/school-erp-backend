import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { examMarks, examSectionMarks, examSections, exams, subjects } from '../../db/schemas/tenant.schema.js';
import type { TenantDb } from '../../db/tenant/tenant-db.js';

export interface StudentProgressSection {
  sectionId: string;
  label: string;
  marksObtained: number;
  maxMarks: number;
  percentage: number;
}

export interface StudentProgressExam {
  examId: string;
  title: string;
  examType: string;
  examDate: string;
  subjectId: string;
  subjectName: string;
  marksObtained: number;
  maxMarks: number;
  percentage: number;
  bucket: string;
  isAbsent: boolean;
  /** Only ever true in staff views: families cannot see these marks yet. */
  isDraft: boolean;
  sections: StudentProgressSection[];
}

export interface StudentProgressView {
  overallAveragePercentage: number;
  subjectTrends: Array<{
    subjectId: string;
    subjectName: string;
    examsCount: number;
    averagePercentage: number;
    latestPercentage: number;
    latestBucket: string;
  }>;
  /** Newest first, at most RECENT_EXAM_LIMIT exams. */
  recentExams: StudentProgressExam[];
}

const RECENT_EXAM_LIMIT = 30;

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * One student's marks: subject trends, recent exams and each exam's sections.
 * Families get published marks only (`publishedOnly`). Absent students are left out of every average.
 */
export async function buildStudentProgress(
  db: TenantDb,
  studentId: string,
  options: { publishedOnly: boolean },
): Promise<StudentProgressView> {
  const conditions = [eq(examMarks.studentId, studentId)];
  if (options.publishedOnly) conditions.push(isNotNull(exams.marksPublishedAt));

  const rows = await db
    .select({
      markId: examMarks.id,
      examId: exams.id,
      title: exams.title,
      examType: exams.examType,
      examDate: exams.examDate,
      subjectId: subjects.id,
      subjectName: subjects.name,
      marksObtained: examMarks.marksObtained,
      maxMarks: exams.maxMarks,
      percentage: examMarks.percentage,
      bucket: examMarks.bucket,
      isAbsent: examMarks.isAbsent,
      isDraft: sql<boolean>`${exams.marksPublishedAt} IS NULL`,
    })
    .from(examMarks)
    .innerJoin(exams, eq(examMarks.examId, exams.id))
    .innerJoin(subjects, eq(exams.subjectId, subjects.id))
    .where(and(...conditions))
    .orderBy(desc(exams.examDate));

  const markIds = rows.map((row) => row.markId);
  const sectionRows =
    markIds.length === 0
      ? []
      : await db
          .select({
            examMarkId: examSectionMarks.examMarkId,
            sectionId: examSections.id,
            label: examSections.label,
            marksPerQuestion: examSections.marksPerQuestion,
            questionCount: examSections.questionCount,
            marksObtained: examSectionMarks.marksObtained,
          })
          .from(examSectionMarks)
          .innerJoin(examSections, eq(examSectionMarks.sectionId, examSections.id))
          .where(inArray(examSectionMarks.examMarkId, markIds))
          .orderBy(asc(examSections.position));

  // Rows are newest first, so the first row seen for a subject is its latest exam.
  const appeared = rows.filter((row) => !row.isAbsent);
  const subjectMap = new Map<
    string,
    { subjectId: string; subjectName: string; sum: number; count: number; latestPercentage: number; latestBucket: string }
  >();
  let grandSum = 0;
  for (const row of appeared) {
    grandSum += row.percentage;
    const existing = subjectMap.get(row.subjectId);
    if (existing) {
      existing.sum += row.percentage;
      existing.count += 1;
    } else {
      subjectMap.set(row.subjectId, {
        subjectId: row.subjectId,
        subjectName: row.subjectName,
        sum: row.percentage,
        count: 1,
        latestPercentage: row.percentage,
        latestBucket: row.bucket,
      });
    }
  }

  return {
    overallAveragePercentage: appeared.length > 0 ? round2(grandSum / appeared.length) : 0,
    subjectTrends: Array.from(subjectMap.values()).map((s) => ({
      subjectId: s.subjectId,
      subjectName: s.subjectName,
      examsCount: s.count,
      averagePercentage: round2(s.sum / s.count),
      latestPercentage: s.latestPercentage,
      latestBucket: s.latestBucket,
    })),
    recentExams: rows.slice(0, RECENT_EXAM_LIMIT).map((row) => ({
      examId: row.examId,
      title: row.title,
      examType: row.examType,
      examDate: row.examDate,
      subjectId: row.subjectId,
      subjectName: row.subjectName,
      marksObtained: row.marksObtained,
      maxMarks: row.maxMarks,
      percentage: row.percentage,
      bucket: row.bucket,
      isAbsent: row.isAbsent,
      isDraft: row.isDraft,
      sections: sectionRows
        .filter((section) => section.examMarkId === row.markId)
        .map((section) => {
          const maxMarks = section.marksPerQuestion * section.questionCount;
          return {
            sectionId: section.sectionId,
            label: section.label,
            marksObtained: section.marksObtained,
            maxMarks,
            percentage: round2((section.marksObtained / maxMarks) * 100),
          };
        }),
    })),
  };
}
