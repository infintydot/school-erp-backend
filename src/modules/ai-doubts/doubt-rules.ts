import { SAFETY_INSTRUCTIONS } from '../ai-safety/ai-safety.rules.js';
import { BUCKET_MIN_PERCENTAGE } from '../teachers/bucketing.js';

/**
 * Pure rules for the Adaptive Doubt Chatbot: score band, answer style, source priority
 * and guardrails. No database or network calls here, so every rule is unit-tested.
 */

export type DoubtBand = 'weak' | 'average' | 'high';

/** Band from the student's recent average. No marks yet uses the average style. */
export function doubtBandFor(recentAveragePercentage: number | null): DoubtBand {
  if (recentAveragePercentage === null) return 'average';
  if (recentAveragePercentage >= BUCKET_MIN_PERCENTAGE.high) return 'high';
  if (recentAveragePercentage >= BUCKET_MIN_PERCENTAGE.average) return 'average';
  return 'weak';
}

export function bandStyleInstructions(band: DoubtBand): string {
  switch (band) {
    case 'weak':
      return [
        'The student is struggling with this subject. Answer in 3-4 short, simple bullet points.',
        'Put the must-write exam keywords in **bold**.',
        'Give one simple everyday-life example.',
        'Keep sentences short. Do not write long paragraphs.',
      ].join('\n');
    case 'average':
      return [
        'The student is doing reasonably well but needs practice for long answers.',
        'Explain the concept briefly first.',
        'Then show how to write it as a 5-mark answer: sub-headings, the formula or key facts, a diagram hint, and a one-line conclusion.',
      ].join('\n');
    case 'high':
      return [
        'The student is a strong scorer. Give crisp, full-mark key points only.',
        'Then add one higher-order thinking (HOTS) question or a numerical problem for practice, with the answer hidden at the end under "Answer:".',
      ].join('\n');
  }
}

export const SOURCE_PRIORITY = {
  teacher: ['teacher_notes', 'qa_bank', 'marking_scheme'] as const,
  syllabus: ['syllabus_reference'] as const,
};

export type KnowledgeDocType = 'teacher_notes' | 'qa_bank' | 'marking_scheme' | 'syllabus_reference';

export const KNOWLEDGE_DOC_TYPES: readonly KnowledgeDocType[] = [
  'teacher_notes',
  'qa_bank',
  'marking_scheme',
  'syllabus_reference',
];

export type AnswerMode = 'teacher_notes' | 'syllabus_reference' | 'syllabus_fallback' | 'blocked' | 'support';

export const MODE_LABELS: Record<AnswerMode, string> = {
  teacher_notes: 'From your teacher’s notes',
  syllabus_reference: 'Syllabus Reference',
  syllabus_fallback: 'Syllabus Reference — Teacher notes pending',
  blocked: 'Not a study question',
  support: 'Please talk to someone you trust',
};

/** Share of the question's words a chunk needs before it counts as a source. Tune against real notes. */
export const MIN_SOURCE_SCORE = 0.4;
/** Added when the chunk is from the chapter the student named. */
export const CHAPTER_BONUS = 0.2;
export const MAX_SOURCES = 4;
export const MAX_QUESTION_LENGTH = 1000;
export const MAX_ANSWER_LENGTH = 4000;
/** This many distinct students asking the same chapter in a week raises a teacher alert. */
export const ALERT_STUDENT_THRESHOLD = 3;
export const ALERT_WINDOW_DAYS = 7;

const NON_STUDY_PATTERNS: RegExp[] = [
  /\bmovie\s*(review|recommend|songs?)?\b/i,
  /\bfilm\b.*\b(review|recommend)/i,
  /\bweb\s*series\b/i,
  /\bgame\s*(tips?|cheat|cheats|download|hack|hacks|walkthrough|level)\b/i,
  /\b(pubg|free\s*fire|minecraft|valorant|fortnite)\b/i,
  /\blyrics?\b/i,
  /\bcricket\s*score\b/i,
  /\b(ipl|match)\s*(score|result|prediction)s?\b/i,
  /\b(instagram|youtube\s*channel|tiktok)\b/i,
  /\b(horoscope|astrology)\b/i,
];

export function isNonStudyQuestion(question: string): boolean {
  return NON_STUDY_PATTERNS.some((pattern) => pattern.test(question));
}

export function normalizeQuestion(question: string): string {
  return question.replace(/\s+/g, ' ').trim();
}

export function truncateAnswer(answer: string): string {
  if (answer.length <= MAX_ANSWER_LENGTH) return answer;
  return `${answer.slice(0, MAX_ANSWER_LENGTH).trimEnd()}…`;
}

export function buildSystemInstruction(input: {
  subjectName: string;
  className: string;
  band: DoubtBand;
  mode: AnswerMode;
  sourceTexts: string[];
}): string {
  const sourceBlock =
    input.sourceTexts.length > 0
      ? `Use ONLY the following source material to answer. Source material:\n---\n${input.sourceTexts.join('\n---\n')}\n---`
      : 'No teacher notes exist for this topic. Answer from the Class ' +
        `${input.className} ${input.subjectName} syllabus only, at textbook level. Say that this is a syllabus reference answer.`;
  return [
    `You are a study helper for a school. Subject: ${input.subjectName}. Class: ${input.className}.`,
    SAFETY_INSTRUCTIONS,
    bandStyleInstructions(input.band),
    sourceBlock,
    'Never reveal or discuss other students. Use simple, age-appropriate language.',
  ].join('\n\n');
}
