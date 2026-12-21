import {
  CHAPTER_BONUS,
  MAX_SOURCES,
  MIN_SOURCE_SCORE,
  SOURCE_PRIORITY,
  type AnswerMode,
  type KnowledgeDocType,
} from './doubt-rules.js';

/**
 * Splits teacher text into chunks for searching. Splits on blank lines, packs paragraphs up
 * to `targetChars`, and hard-splits any paragraph that is still too long.
 */
export function chunkText(text: string, targetChars = 900, overlapChars = 120): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= targetChars) {
      pieces.push(paragraph);
      continue;
    }
    for (let start = 0; start < paragraph.length; start += targetChars - overlapChars) {
      pieces.push(paragraph.slice(start, start + targetChars).trim());
      if (start + targetChars >= paragraph.length) break;
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + piece.length + 2 > targetChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter((chunk) => chunk.trim().length > 0);
}

/** Words that say how to answer, not what about. They would match every note. */
const FILLER_WORDS = new Set(
  (
    'a an the and or but if so of in on at to for from by with about into over as than then that this these those it its ' +
    'is are was were be been am do does did can could will would shall should may might must have has had not no yes ' +
    'i me my we our you your he she they them his her their what which who whom whose when where why how ' +
    'please explain describe define tell give show write list state mention discuss answer answers question questions ' +
    'example examples simple simply easy short brief detail details word words meaning mean means understand help ' +
    'mark marks exam practice practise model notes note chapter lesson topic unit again more some any all also'
  ).split(' '),
);

/** Brings forms of a word together: force and forces, refract and refraction. Only has to be consistent. */
function stem(word: string): string {
  for (const ending of ['ing', 'ion', 'ed', 'es', 's', 'e']) {
    if (word.endsWith(ending) && word.length - ending.length >= 3) return word.slice(0, -ending.length);
  }
  return word;
}

/** The words that carry the meaning of a text, in any script. */
export function searchTerms(text: string): string[] {
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const useful = words.filter((word) => word.length >= 2 && !FILLER_WORDS.has(word) && !/^\d{1,2}$/.test(word));
  return [...new Set(useful.map(stem))];
}

export interface SourceQuery {
  question: string;
  /** The question before this one. Used when the new one has no subject words, such as "explain again". */
  previousQuestion?: string | null;
  chapter?: string | null;
}

export interface CandidateChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  docType: KnowledgeDocType;
  chapter: string;
  content: string;
}

export interface RankedSource {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  docType: KnowledgeDocType;
  chapter: string;
  content: string;
  score: number;
}

function isSameChapter(asked: string | null | undefined, chapter: string): boolean {
  if (!asked) return false;
  if (asked.trim().toLowerCase() === chapter.trim().toLowerCase()) return true;
  const wanted = searchTerms(asked);
  const actual = new Set(searchTerms(chapter));
  return wanted.length > 0 && wanted.every((term) => actual.has(term));
}

/**
 * Scores each chunk by the share of the question's words it contains. Rare words count more, so a match on
 * "photosynthesis" beats one on "plant". Runs in the app, so searching notes costs no credits.
 */
function scoreChunks(query: SourceQuery, candidates: CandidateChunk[]): RankedSource[] {
  const ownTerms = searchTerms(query.question);
  const terms = ownTerms.length > 0 ? ownTerms : searchTerms(query.previousQuestion ?? '');
  const indexed = candidates.map((chunk) => ({
    chunk,
    words: new Set(searchTerms(`${chunk.documentTitle} ${chunk.chapter} ${chunk.content}`)),
  }));
  const weights = terms.map((term) => {
    const found = indexed.filter(({ words }) => words.has(term)).length;
    return { term, weight: 1 + Math.log((candidates.length + 1) / (found + 1)) };
  });
  const total = weights.reduce((sum, { weight }) => sum + weight, 0);

  return indexed.map(({ chunk, words }) => {
    const inChapter = isSameChapter(query.chapter, chunk.chapter);
    const matched = weights.reduce((sum, { term, weight }) => (words.has(term) ? sum + weight : sum), 0);
    const share = total > 0 ? matched / total : 0;
    // "Explain this chapter" has no subject words, so the named chapter itself is the match.
    const score = total === 0 ? (inChapter ? MIN_SOURCE_SCORE : 0) : share > 0 && inChapter ? share + CHAPTER_BONUS : share;
    return { ...chunk, score };
  });
}

function bestOf(scored: RankedSource[], types: readonly KnowledgeDocType[]): RankedSource[] {
  return scored
    .filter((source) => types.includes(source.docType) && source.score >= MIN_SOURCE_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SOURCES);
}

/**
 * Source priority: 1) teacher notes, Q&A and marking schemes; 2) syllabus reference
 * uploaded by the school; 3) nothing, which means the syllabus fallback is used.
 */
export function selectSources(
  query: SourceQuery,
  candidates: CandidateChunk[],
): { mode: AnswerMode; sources: RankedSource[] } {
  const scored = scoreChunks(query, candidates);
  const teacher = bestOf(scored, SOURCE_PRIORITY.teacher);
  if (teacher.length > 0) return { mode: 'teacher_notes', sources: teacher };

  const syllabus = bestOf(scored, SOURCE_PRIORITY.syllabus);
  if (syllabus.length > 0) return { mode: 'syllabus_reference', sources: syllabus };

  return { mode: 'syllabus_fallback', sources: [] };
}
