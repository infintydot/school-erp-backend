import { AppError, BadRequestError, ServiceUnavailableError } from '../../lib/errors.js';

/**
 * Model-provider boundary. Services depend on this interface, so tests can use a fake
 * and the app can switch providers without touching the doubt pipeline.
 */
export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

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

export interface EmbedInput {
  model: string;
  texts: string[];
  taskType: EmbeddingTaskType;
  dimensions: number;
}

export interface GeminiModelInfo {
  id: string;
  displayName: string;
  supportedMethods: string[];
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

export interface EmbedResult {
  vectors: number[][];
  usage: TokenUsage;
}

export interface PdfTextResult {
  text: string;
  usage: TokenUsage;
}

/** Rough token count from text length (about four characters per token). Used only when no count is reported. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface AiProvider {
  generateText(input: GenerateTextInput): Promise<GenerateTextResult>;
  embedTexts(input: EmbedInput): Promise<EmbedResult>;
  extractPdfText(input: { model: string; pdfBase64: string }): Promise<PdfTextResult>;
  listModels(): Promise<GeminiModelInfo[]>;
}

/** Raised when the provider rejects a call or returns nothing usable. Never includes the API key. */
export class AiProviderError extends AppError {
  constructor(message: string, statusCode = 502) {
    super({ message, statusCode: statusCode as 502, code: 'AI_PROVIDER_ERROR' });
  }
}

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const EMBED_BATCH_LIMIT = 100;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface GeminiTextPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  /** Thinking tokens are billed as output, so they count toward output usage. */
  thoughtsTokenCount?: number;
}

/** Uses the provider's reported counts when present, otherwise estimates them from the text. */
function usageFrom(meta: GeminiUsageMetadata | undefined, estimatedInputTokens: number, outputText: string): TokenUsage {
  if (meta && typeof meta.promptTokenCount === 'number') {
    return {
      inputTokens: meta.promptTokenCount,
      outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
      estimated: false,
    };
  }
  return { inputTokens: estimatedInputTokens, outputTokens: estimateTokens(outputText), estimated: true };
}

/** Gemini REST client. Uses the API key in the `x-goog-api-key` header only. */
export class GeminiClient implements AiProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly baseUrl: string = GEMINI_BASE_URL,
  ) {}

  private async call<T>(path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'x-goog-api-key': this.apiKey,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ServiceUnavailableError('The AI service could not be reached. Please try again.');
    }

    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string } })
      | null;
    if (!response.ok) {
      const providerMessage = payload?.error?.message ?? `HTTP ${response.status}`;
      throw new AiProviderError(`AI provider error: ${providerMessage}`, response.status === 429 ? 429 : 502);
    }
    if (!payload) throw new AiProviderError('AI provider returned an empty response');
    return payload;
  }

  async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
    const contents = [
      ...input.history.map((turn) => ({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.content }],
      })),
      { role: 'user', parts: [{ text: input.userMessage }] },
    ];
    const payload = await this.call<{
      candidates?: Array<{ content?: { parts?: GeminiTextPart[] }; finishReason?: string }>;
      promptFeedback?: { blockReason?: string };
      usageMetadata?: GeminiUsageMetadata;
    }>(`/models/${encodeURIComponent(input.model)}:generateContent`, {
      systemInstruction: { parts: [{ text: input.systemInstruction }] },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: input.maxOutputTokens ?? 1024,
      },
    });
    if (payload.promptFeedback?.blockReason) {
      throw new AiProviderError('The AI service declined this question.', 422);
    }
    const text = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? '')
      .join('')
      .trim();
    if (!text) throw new AiProviderError('The AI service returned an empty answer.');
    const inputText = [input.systemInstruction, ...input.history.map((t) => t.content), input.userMessage].join('\n');
    return { text, usage: usageFrom(payload.usageMetadata, estimateTokens(inputText), text) };
  }

  async embedTexts(input: EmbedInput): Promise<EmbedResult> {
    const vectors: number[][] = [];
    for (let start = 0; start < input.texts.length; start += EMBED_BATCH_LIMIT) {
      const batch = input.texts.slice(start, start + EMBED_BATCH_LIMIT);
      const modelName = `models/${input.model}`;
      const payload = await this.call<{ embeddings?: Array<{ values?: number[] }> }>(
        `/models/${encodeURIComponent(input.model)}:batchEmbedContents`,
        {
          requests: batch.map((text) => ({
            model: modelName,
            content: { parts: [{ text }] },
            taskType: input.taskType,
            outputDimensionality: input.dimensions,
          })),
        },
      );
      const embeddings = payload.embeddings ?? [];
      if (embeddings.length !== batch.length) {
        throw new AiProviderError('The AI service returned fewer embeddings than requested.');
      }
      for (const item of embeddings) {
        if (!item.values || item.values.length !== input.dimensions) {
          throw new AiProviderError('The AI service returned an embedding with the wrong size.');
        }
        vectors.push(item.values);
      }
    }
    // The embeddings endpoint does not report token counts, so they are estimated from the text sent.
    const inputTokens = input.texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    return { vectors, usage: { inputTokens, outputTokens: 0, estimated: true } };
  }

  async extractPdfText(input: { model: string; pdfBase64: string }): Promise<PdfTextResult> {
    const payload = await this.call<{
      candidates?: Array<{ content?: { parts?: GeminiTextPart[] } }>;
      usageMetadata?: GeminiUsageMetadata;
    }>(`/models/${encodeURIComponent(input.model)}:generateContent`, {
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: 'application/pdf', data: input.pdfBase64 } },
            {
              text: 'Extract the complete text of this document exactly as written, in reading order. Keep headings and numbered questions. Output only the text.',
            },
          ],
        },
      ],
      generationConfig: { temperature: 0, maxOutputTokens: 8192 },
    });
    const text = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? '')
      .join('')
      .trim();
    if (!text) throw new BadRequestError('No readable text was found in this PDF.');
    // The PDF bytes are not countable from text, so the input estimate is based on the upload size.
    return { text, usage: usageFrom(payload.usageMetadata, Math.ceil(input.pdfBase64.length / 4), text) };
  }

  async listModels(): Promise<GeminiModelInfo[]> {
    const payload = await this.call<{
      models?: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[] }>;
    }>('/models?pageSize=1000');
    return (payload.models ?? []).map((model) => ({
      id: model.name.replace(/^models\//, ''),
      displayName: model.displayName ?? model.name,
      supportedMethods: model.supportedGenerationMethods ?? [],
    }));
  }
}
