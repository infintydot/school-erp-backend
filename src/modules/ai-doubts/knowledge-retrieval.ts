import {
  MAX_SOURCES,
  MIN_SOURCE_SCORE,
  SOURCE_PRIORITY,
  type AnswerMode,
  type KnowledgeDocType,
} from './doubt-rules.js';

/**
 * Splits teacher text into chunks for embedding. Splits on blank lines, packs paragraphs up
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

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface CandidateChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  docType: KnowledgeDocType;
  chapter: string;
  content: string;
  embedding: number[];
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

function rankWithin(query: number[], candidates: CandidateChunk[], types: readonly KnowledgeDocType[]) {
  return candidates
    .filter((chunk) => (types as readonly string[]).includes(chunk.docType))
    .map((chunk) => ({
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      docType: chunk.docType,
      chapter: chunk.chapter,
      content: chunk.content,
      score: cosineSimilarity(query, chunk.embedding),
    }))
    .filter((source) => source.score >= MIN_SOURCE_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SOURCES);
}

/**
 * Source priority: 1) teacher notes, Q&A and marking schemes; 2) syllabus reference
 * uploaded by the school; 3) nothing, which means the syllabus fallback is used.
 */
export function selectSources(
  query: number[],
  candidates: CandidateChunk[],
): { mode: AnswerMode; sources: RankedSource[] } {
  const teacher = rankWithin(query, candidates, SOURCE_PRIORITY.teacher);
  if (teacher.length > 0) return { mode: 'teacher_notes', sources: teacher };

  const syllabus = rankWithin(query, candidates, SOURCE_PRIORITY.syllabus);
  if (syllabus.length > 0) return { mode: 'syllabus_reference', sources: syllabus };

  return { mode: 'syllabus_fallback', sources: [] };
}
