import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret } from '../../src/modules/ai-doubts/secret-box.js';
import { chunkText, searchTerms, selectSources, type CandidateChunk } from '../../src/modules/ai-doubts/knowledge-retrieval.js';
import {
  buildSystemInstruction,
  doubtBandFor,
  isNonStudyQuestion,
  truncateAnswer,
  MAX_ANSWER_LENGTH,
} from '../../src/modules/ai-doubts/doubt-rules.js';
import { AiProviderError, AiRefusalError, ClaudeClient } from '../../src/modules/ai-doubts/ai-provider.js';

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

describe('searching notes', () => {
  const chunk = (id: string, docType: CandidateChunk['docType'], content: string, chapter = 'Chapter 4 Laws of Motion'): CandidateChunk => ({
    chunkId: id,
    documentId: `doc-${id}`,
    documentTitle: `Doc ${id}`,
    docType,
    chapter,
    content,
  });
  const newton = 'Newton first law: a body stays at rest or in uniform motion unless a net force acts on it.';
  const plants = 'Photosynthesis: green plants make food from sunlight, water and carbon dioxide.';

  it('keeps the words that carry meaning, brings word forms together, and reads Tamil', () => {
    expect(searchTerms('Please explain the FORCES in chapter 4')).toEqual(searchTerms('force'));
    expect(searchTerms('refraction')).toEqual(searchTerms('refracted'));
    expect(searchTerms('ஒளிச்சேர்க்கை என்றால் என்ன?')).toContain('ஒளிச்சேர்க்கை');
  });

  it('prefers teacher notes over a syllabus reference, even when the syllabus match is closer', () => {
    const result = selectSources({ question: 'Explain Newton first law of inertia' }, [
      chunk('syllabus', 'syllabus_reference', `${newton} This is the law of inertia.`),
      chunk('notes', 'teacher_notes', newton),
    ]);
    expect(result.mode).toBe('teacher_notes');
    expect(result.sources.map((s) => s.chunkId)).toEqual(['notes']);
  });

  it('falls back to the syllabus reference when no teacher chunk is relevant enough', () => {
    const result = selectSources({ question: 'What is photosynthesis?' }, [
      chunk('notes', 'teacher_notes', newton),
      chunk('syllabus', 'syllabus_reference', plants, 'Chapter 6 Life Processes'),
    ]);
    expect(result.mode).toBe('syllabus_reference');
    expect(result.sources[0]!.chunkId).toBe('syllabus');
  });

  it('uses the syllabus fallback when nothing is relevant, also when one common word matches', () => {
    const notes = [chunk('notes', 'teacher_notes', newton)];
    expect(selectSources({ question: 'Explain photosynthesis' }, notes)).toEqual({ mode: 'syllabus_fallback', sources: [] });
    expect(selectSources({ question: 'Does the body need vitamins and minerals?' }, notes).sources).toEqual([]);
  });

  it('uses the question before for a follow-up, and the named chapter when there are no subject words', () => {
    const notes = [chunk('motion', 'teacher_notes', newton), chunk('plants', 'teacher_notes', plants, 'Chapter 6 Life Processes')];
    const followUp = selectSources({ question: 'Explain again with an example', previousQuestion: 'What is photosynthesis?' }, notes);
    expect(followUp.sources.map((s) => s.chunkId)).toEqual(['plants']);
    const chapter = selectSources({ question: 'Explain this chapter', chapter: 'laws of motion' }, notes);
    expect(chapter.sources.map((s) => s.chunkId)).toEqual(['motion']);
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

describe('Claude client', () => {
  const usage = { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: null, cache_read_input_tokens: null };
  const reply = (content: unknown[], stop_reason = 'end_turn') => ({
    body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason, usage },
  });

  function setup(responses: Array<{ status?: number; body: unknown }>) {
    const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    const fetch = async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body ? JSON.parse(init.body as string) : {} });
      const next = responses.shift()!;
      return new Response(JSON.stringify(next.body), {
        status: next.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    return { calls, client: new ClaudeClient('SECRET-KEY', { fetch, baseURL: 'https://example.test', maxRetries: 0 }) };
  }
  const ask = { model: 'claude-haiku-5-5', systemInstruction: 'sys', history: [], userMessage: 'What is force?' };

  it('sends the key only in the header, starts with the student, and skips thinking in the answer', async () => {
    const { client, calls } = setup([
      reply([{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Force ' }, { type: 'text', text: 'is a push.' }]),
    ]);
    const result = await client.generateText({
      ...ask,
      history: [
        { role: 'assistant', content: 'cut off' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ],
    });
    expect(result).toEqual({ text: 'Force is a push.', usage: { inputTokens: 120, outputTokens: 40, estimated: false } });
    expect(calls[0]!.url).toBe('https://example.test/v1/messages');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer SECRET-KEY');
    expect(calls[0]!.body).toMatchObject({ model: 'claude-haiku-5-5', system: 'sys', output_config: { effort: 'low' } });
    expect((calls[0]!.body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    // These settings are refused by current Claude models.
    expect(calls[0]!.body).not.toHaveProperty('temperature');
  });

  it('turns a safety refusal into a message a student can read', async () => {
    const { client } = setup([reply([], 'refusal')]);
    const error = await client.generateText(ask).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiRefusalError);
    expect((error as Error).message).toContain('ask your teacher');
  });

  it('sorts a student message first, and never passes on an answer to an unsafe one', async () => {
    const json = (value: unknown) => reply([{ type: 'text', text: JSON.stringify(value) }]);
    const { client, calls } = setup([
      json({ category: 'ok', answer: ' Force is a push. ' }),
      json({ category: 'unsuitable', answer: 'should not be shown' }),
      reply([{ type: 'text', text: '{"category":"ok","answer":"cut o' }], 'max_tokens'),
    ]);
    expect(await client.answerStudent(ask)).toMatchObject({ category: 'ok', text: 'Force is a push.' });
    expect(calls[0]!.body).toMatchObject({ output_config: { effort: 'low', format: { type: 'json_schema' } } });
    expect(await client.answerStudent(ask)).toMatchObject({ category: 'unsuitable', text: '' });
    await expect(client.answerStudent(ask)).rejects.toBeInstanceOf(AiProviderError);
  });

  it('offers only models that accept the settings it sends', async () => {
    const model = (id: string, supported: boolean) => ({
      id, type: 'model', display_name: id, created_at: '2026-10-07T00:00:00Z', capabilities: { effort: { supported, low: { supported } } },
    });
    const { client } = setup([
      { body: { data: [model('claude-haiku-5-5', true), model('claude-haiku-4-5', false)], has_more: false, first_id: null, last_id: null } },
    ]);
    expect(await client.listModels()).toEqual([{ id: 'claude-haiku-5-5', displayName: 'claude-haiku-5-5' }]);
  });

  it('turns provider errors into safe errors without the key', async () => {
    const failure = (status: number, message: string) => ({ status, body: { type: 'error', error: { type: 'api_error', message } } });
    const { client } = setup([failure(401, 'invalid x-api-key'), failure(400, 'Your credit balance is too low'), failure(429, 'slow down')]);
    const errors = [];
    for (let i = 0; i < 3; i += 1) errors.push(await client.generateText(ask).catch((e: unknown) => e as AiProviderError));
    expect(errors.every((e) => e instanceof AiProviderError)).toBe(true);
    expect(errors.map((e) => (e as Error).message)).toEqual([
      'Claude did not accept this API key.',
      'AI provider error: Your credit balance is too low',
      'AI provider error: slow down',
    ]);
    expect((errors[2] as AiProviderError).statusCode).toBe(429);
    expect(JSON.stringify(errors)).not.toContain('SECRET-KEY');
  });
});
