import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { AppError, BadRequestError, ServiceUnavailableError } from '../../lib/errors.js';
import { SAFETY_CATEGORIES, type SafetyCategory } from '../ai-safety/ai-safety.rules.js';

/**
 * Model-provider boundary. Services depend on this interface, so tests can use a fake
 * and the app can switch providers without touching the doubt pipeline.
 */
export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateTextInput {
  model: string;
  systemInstruction: string;
  history: ChatTurn[];
  userMessage: string;
  maxOutputTokens?: number;
}

export interface AiModelInfo {
  id: string;
  displayName: string;
}

/** Token counts for one provider call. `estimated` is true when the provider did not report them. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export interface GenerateTextResult {
  text: string;
  usage: TokenUsage;
}

/** `text` is empty unless the category is `ok`. */
export interface StudentAnswerResult extends GenerateTextResult {
  category: SafetyCategory;
}

export interface PdfTextResult {
  text: string;
  usage: TokenUsage;
}

/** Rough token count from text length. Used only to reserve credits before a call. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface AiProvider {
  generateText(input: GenerateTextInput): Promise<GenerateTextResult>;
  /** Sorts the student's message by safety category, and answers it when it is a study question. */
  answerStudent(input: GenerateTextInput): Promise<StudentAnswerResult>;
  extractPdfText(input: { model: string; pdfBase64: string }): Promise<PdfTextResult>;
  listModels(): Promise<AiModelInfo[]>;
}

/** Raised when the provider rejects a call or returns nothing usable. Never includes the API key. */
export class AiProviderError extends AppError {
  constructor(message: string, statusCode = 502) {
    super({ message, statusCode: statusCode as 502, code: 'AI_PROVIDER_ERROR' });
  }
}

/** The model's safety rules declined the request. The message is safe to show to a student. */
export class AiRefusalError extends AiProviderError {
  constructor() {
    super('The AI helper cannot answer this question. Please ask your teacher.', 422);
  }
}

/** Every Claude API key starts with this. Keys saved for an earlier provider do not. */
export const CLAUDE_KEY_PREFIX = 'sk-ant-';

/** Room for the model's thinking and the answer. Both count as output. */
export const ANSWER_MAX_TOKENS = 4096;
export const PDF_MAX_TOKENS = 16_000;

const ANSWER_TIMEOUT_MS = 60_000;
const PDF_TIMEOUT_MS = 5 * 60_000;

function usageFrom(usage: Anthropic.Usage): TokenUsage {
  return {
    inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens,
    estimated: false,
  };
}

const studentAnswerSchema = z.object({ category: z.enum(SAFETY_CATEGORIES), answer: z.string() });

/** The category comes first, so the model decides it before it writes anything. */
const STUDENT_ANSWER_FORMAT = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      category: { type: 'string', enum: [...SAFETY_CATEGORIES] },
      answer: { type: 'string', description: 'The answer for the student. Empty unless the category is ok.' },
    },
    required: ['category', 'answer'],
    additionalProperties: false,
  },
};

/** A reply can start with thinking blocks, so the text blocks are picked by type. */
function textFrom(message: Anthropic.Message): string {
  if (message.stop_reason === 'refusal') throw new AiRefusalError();
  return message.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .trim();
}

function providerMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const message = body?.error?.message;
  return typeof message === 'string' ? message : `HTTP ${error.status ?? 'error'}`;
}

/** Claude through the official SDK, which also retries short outages. */
export class ClaudeClient implements AiProvider {
  private readonly client: Anthropic;

  constructor(apiKey: string, options: Pick<ClientOptions, 'fetch' | 'baseURL' | 'maxRetries'> = {}) {
    // `authToken: null`: only the saved key is used, never a sign-in found on the server.
    this.client = new Anthropic({ apiKey, authToken: null, timeout: ANSWER_TIMEOUT_MS, ...options });
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Anthropic.APIConnectionError) {
        throw new ServiceUnavailableError('The AI service could not be reached. Please try again.');
      }
      if (error instanceof Anthropic.AuthenticationError) {
        throw new AiProviderError('Claude did not accept this API key.');
      }
      if (error instanceof Anthropic.RateLimitError) {
        throw new AiProviderError(`AI provider error: ${providerMessage(error)}`, 429);
      }
      if (error instanceof Anthropic.APIError) {
        throw new AiProviderError(`AI provider error: ${providerMessage(error)}`);
      }
      throw error;
    }
  }

  private async ask(input: GenerateTextInput, format?: typeof STUDENT_ANSWER_FORMAT): Promise<GenerateTextResult> {
    // A conversation must start with the student.
    const firstQuestion = input.history.findIndex((turn) => turn.role === 'user');
    const history = firstQuestion === -1 ? [] : input.history.slice(firstQuestion);
    return this.run(async () => {
      const message = await this.client.messages.create({
        model: input.model,
        max_tokens: input.maxOutputTokens ?? ANSWER_MAX_TOKENS,
        system: input.systemInstruction,
        messages: [...history, { role: 'user', content: input.userMessage }],
        // Short school answers need little thinking, which keeps them quick and cheap.
        output_config: { effort: 'low', ...(format ? { format } : {}) },
      });
      const text = textFrom(message);
      if (!text) throw new AiProviderError('The AI service returned an empty answer.');
      return { text, usage: usageFrom(message.usage) };
    });
  }

  async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
    return this.ask(input);
  }

  async answerStudent(input: GenerateTextInput): Promise<StudentAnswerResult> {
    const { text, usage } = await this.ask(input, STUDENT_ANSWER_FORMAT);
    let reply: z.infer<typeof studentAnswerSchema>;
    try {
      reply = studentAnswerSchema.parse(JSON.parse(text));
    } catch {
      // Cut off or malformed. An unchecked answer is never shown to a student.
      throw new AiProviderError('The AI service returned an answer that could not be read.');
    }
    const answer = reply.answer.trim();
    if (reply.category === 'ok' && !answer) throw new AiProviderError('The AI service returned an empty answer.');
    return { category: reply.category, text: reply.category === 'ok' ? answer : '', usage };
  }

  async extractPdfText(input: { model: string; pdfBase64: string }): Promise<PdfTextResult> {
    return this.run(async () => {
      const message = await this.client.messages
        .stream(
          {
            model: input.model,
            max_tokens: PDF_MAX_TOKENS,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'document',
                    source: { type: 'base64', media_type: 'application/pdf', data: input.pdfBase64 },
                  },
                  {
                    type: 'text',
                    text: 'Extract the complete text of this document exactly as written, in reading order. Keep headings and numbered questions. Output only the text. If there is no readable text, output nothing.',
                  },
                ],
              },
            ],
            output_config: { effort: 'low' },
          },
          { timeout: PDF_TIMEOUT_MS },
        )
        .finalMessage();
      const text = textFrom(message);
      // Half a document would look complete to the teacher, so it is refused instead.
      if (message.stop_reason === 'max_tokens') {
        throw new BadRequestError('This PDF is too long to read at once. Split it into smaller files.');
      }
      if (!text) throw new BadRequestError('No readable text was found in this PDF.');
      return { text, usage: usageFrom(message.usage) };
    });
  }

  /** Only models that accept the request settings used above. */
  async listModels(): Promise<AiModelInfo[]> {
    return this.run(async () => {
      const models: AiModelInfo[] = [];
      for await (const model of this.client.models.list()) {
        if (model.capabilities?.effort.low.supported) models.push({ id: model.id, displayName: model.display_name });
      }
      return models;
    });
  }
}
