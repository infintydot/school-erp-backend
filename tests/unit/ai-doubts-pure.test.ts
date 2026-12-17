import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret } from '../../src/modules/ai-doubts/secret-box.js';
import { chunkText, cosineSimilarity, selectSources, type CandidateChunk } from '../../src/modules/ai-doubts/knowledge-retrieval.js';
import {
  buildSystemInstruction,
  doubtBandFor,
  isNonStudyQuestion,
  truncateAnswer,
  MAX_ANSWER_LENGTH,
} from '../../src/modules/ai-doubts/doubt-rules.js';
import { GeminiClient, AiProviderError } from '../../src/modules/ai-doubts/ai-provider.js';

const KEY = randomBytes(32).toString('base64');

describe('secret box', () => {
  it('round-trips a secret and never stores it in plain text', () => {
    const encrypted = encryptSecret('AIza-test-key-123', KEY);
    expect(encrypted).not.toContain('AIza-test-key-123');
    expect(decryptSecret(encrypted, KEY)).toBe('AIza-test-key-123');
  });

  it('fails to decrypt with another key or a tampered value', () => {
    const encrypted = encryptSecret('secret', KEY);
    expect(() => decryptSecret(encrypted, randomBytes(32).toString('base64'))).toThrow();
    const parts = encrypted.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptSecret(parts.join('.'), KEY)).toThrow();
  });

  it('rejects a key that is not 32 bytes', () => {
    expect(() => encryptSecret('x', Buffer.from('short').toString('base64'))).toThrow(/32 random bytes/);
  });
});

describe('chunking', () => {
  it('keeps short paragraphs together and separates them by blank lines', () => {
    const chunks = chunkText('Force is a push or pull.\n\nNewton first law: a body stays at rest.');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('Newton first law');
  });

  it('splits long text into pieces no bigger than the target', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'word '.repeat(30)}`).join('\n\n');
    const chunks = chunkText(long, 900, 120);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(900);
  });

  it('returns nothing for blank text', () => {
    expect(chunkText('   \n\n  ')).toEqual([]);
  });
});

describe('cosine similarity', () => {
  it('is 1 for identical direction, 0 for orthogonal, and 0 for empty vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('source priority', () => {
  const query = [1, 0];
  const chunk = (id: string, docType: CandidateChunk['docType'], embedding: number[]): CandidateChunk => ({
    chunkId: id,
    documentId: `doc-${id}`,
    documentTitle: `Doc ${id}`,
    docType,
    chapter: 'Chapter 4',
    content: `content ${id}`,
    embedding,
  });

  it('prefers teacher notes over a syllabus reference, even when the syllabus match is closer', () => {
    const result = selectSources(query, [
      chunk('syllabus', 'syllabus_reference', [1, 0]),
      chunk('notes', 'teacher_notes', [0.9, 0.2]),
    ]);
    expect(result.mode).toBe('teacher_notes');
    expect(result.sources.map((s) => s.chunkId)).toEqual(['notes']);
  });

  it('falls back to the syllabus reference when no teacher chunk is relevant enough', () => {
    const result = selectSources(query, [
      chunk('notes', 'teacher_notes', [0, 1]),
      chunk('syllabus', 'syllabus_reference', [1, 0.1]),
    ]);
    expect(result.mode).toBe('syllabus_reference');
    expect(result.sources[0]!.chunkId).toBe('syllabus');
  });

  it('uses the syllabus fallback when nothing is relevant', () => {
    const result = selectSources(query, [chunk('notes', 'teacher_notes', [0, 1])]);
    expect(result).toEqual({ mode: 'syllabus_fallback', sources: [] });
  });
});

describe('doubt bands and guardrails', () => {
  it('maps the recent average to the same bands as the bucketing module', () => {
    expect(doubtBandFor(23)).toBe('weak');
    expect(doubtBandFor(39.9)).toBe('weak');
    expect(doubtBandFor(40)).toBe('average');
    expect(doubtBandFor(70)).toBe('average');
    expect(doubtBandFor(86)).toBe('high');
    expect(doubtBandFor(null)).toBe('average');
  });

  it('blocks non-study messages and allows study questions', () => {
    expect(isNonStudyQuestion('Movie review sollu')).toBe(true);
    expect(isNonStudyQuestion('give me game tips for PUBG')).toBe(true);
    expect(isNonStudyQuestion('Explain Newton\'s third law of motion')).toBe(false);
    expect(isNonStudyQuestion('What is an ecosystem? Give game of food chain example')).toBe(false);
  });

  it('puts the band style and the source-only rule into the system instruction', () => {
    const text = buildSystemInstruction({
      subjectName: 'Physics',
      className: '10-A',
      band: 'weak',
      mode: 'teacher_notes',
      sourceTexts: ['Ohm law: V = IR'],
    });
    expect(text).toContain('3-4 short');
    expect(text).toContain('Use ONLY the following source material');
    expect(text).toContain('Ohm law');
  });

  it('marks the syllabus fallback in the instruction when there are no notes', () => {
    const text = buildSystemInstruction({
      subjectName: 'Science',
      className: '10-A',
      band: 'high',
      mode: 'syllabus_fallback',
      sourceTexts: [],
    });
    expect(text).toContain('syllabus reference answer');
  });

  it('truncates very long answers', () => {
    expect(truncateAnswer('a'.repeat(MAX_ANSWER_LENGTH + 50)).length).toBe(MAX_ANSWER_LENGTH + 1);
  });
});

describe('Gemini client', () => {
  function fakeFetch(responses: Array<{ status?: number; body: unknown }>) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const impl = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const next = responses.shift()!;
      return new Response(JSON.stringify(next.body), {
        status: next.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    return { impl, calls };
  }

  it('sends the key only in the header and joins the answer parts', async () => {
    const { impl, calls } = fakeFetch([
      { body: { candidates: [{ content: { parts: [{ text: 'Force ' }, { text: 'is a push.' }] } }] } },
    ]);
    const client = new GeminiClient('SECRET-KEY', impl, 'https://example.test/v1beta');
    const { text: answer, usage } = await client.generateText({
      model: 'gemini-2.5-flash',
      systemInstruction: 'sys',
      history: [{ role: 'assistant', content: 'earlier' }],
      userMessage: 'What is force?',
    });
    expect(answer).toBe('Force is a push.');
    expect(usage).toMatchObject({ estimated: true });
    expect(calls[0]!.url).toBe('https://example.test/v1beta/models/gemini-2.5-flash:generateContent');
    expect(calls[0]!.url).not.toContain('SECRET-KEY');
    expect((calls[0]!.init!.headers as Record<string, string>)['x-goog-api-key']).toBe('SECRET-KEY');
    const body = JSON.parse(calls[0]!.init!.body as string);
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['model', 'user']);
  });

  it('embeds in batches and checks the vector size', async () => {
    const { impl, calls } = fakeFetch([
      { body: { embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }] } },
    ]);
    const client = new GeminiClient('k', impl, 'https://example.test/v1beta');
    const { vectors } = await client.embedTexts({
      model: 'gemini-embedding-001',
      texts: ['a', 'b'],
      taskType: 'RETRIEVAL_DOCUMENT',
      dimensions: 2,
    });
    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(calls).toHaveLength(1);
  });

  it('reads the token counts Gemini reports, and counts thinking tokens as output', async () => {
    const { impl } = fakeFetch([
      {
        body: {
          candidates: [{ content: { parts: [{ text: 'Done.' }] } }],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10 },
        },
      },
    ]);
    const client = new GeminiClient('k', impl, 'https://example.test/v1beta');
    const { usage } = await client.generateText({
      model: 'gemini-2.5-flash',
      systemInstruction: 's',
      history: [],
      userMessage: 'q',
    });
    expect(usage).toEqual({ inputTokens: 120, outputTokens: 40, estimated: false });
  });

  it('turns provider errors into safe errors without the key', async () => {
    const { impl } = fakeFetch([{ status: 400, body: { error: { message: 'API key not valid' } } }]);
    const client = new GeminiClient('SECRET-KEY', impl, 'https://example.test/v1beta');
    const error = await client.listModels().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as Error).message).toContain('API key not valid');
    expect((error as Error).message).not.toContain('SECRET-KEY');
  });
});
