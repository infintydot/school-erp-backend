import { eq } from 'drizzle-orm';
import { aiSettings } from '../../db/schemas/saas.schema.js';
import { getSaasDb } from '../../db/client.js';
import { BadRequestError, ServiceUnavailableError } from '../../lib/errors.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import {
  AiProviderError,
  GeminiClient,
  type AiProvider,
  type GeminiModelInfo,
} from './ai-provider.js';

const SETTINGS_ID = 'default';

/** Used only when the live model list cannot be fetched (no key yet, or the provider is down). */
export const FALLBACK_CHAT_MODELS: GeminiModelInfo[] = [
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedMethods: ['generateContent'] },
  { id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', supportedMethods: ['generateContent'] },
  { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedMethods: ['generateContent'] },
];
export const FALLBACK_EMBEDDING_MODELS: GeminiModelInfo[] = [
  { id: 'gemini-embedding-001', displayName: 'Gemini Embedding 001', supportedMethods: ['embedContent'] },
];
export const ALLOWED_EMBEDDING_DIMENSIONS = [256, 512, 768, 1024, 1536, 3072] as const;

export interface AiSettingsView {
  enabled: boolean;
  provider: 'gemini';
  chatModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
  apiKeyConfigured: boolean;
  apiKeyHint: string | null;
  encryptionKeyConfigured: boolean;
  updatedAt: string | null;
}

export interface UpdateAiSettingsInput {
  enabled?: boolean;
  chatModel?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  /** A new key to store. `null` removes the stored key. Omit to keep the current key. */
  apiKey?: string | null;
}

export interface RuntimeAi {
  provider: AiProvider;
  chatModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface AiSettingsService {
  getSettings(): Promise<AiSettingsView>;
  updateSettings(input: UpdateAiSettingsInput, actorAuthUserId: string): Promise<AiSettingsView>;
  listModels(): Promise<{ source: 'live' | 'fallback'; chat: GeminiModelInfo[]; embedding: GeminiModelInfo[] }>;
  testConnection(): Promise<{ ok: true; chatModel: string; embeddingModel: string; dimensions: number }>;
  /** Used by the school features. Throws a clear error when AI is off or not configured. */
  getRuntime(): Promise<RuntimeAi>;
}

interface StoredSettings {
  enabled: boolean;
  provider: string;
  chatModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
  apiKeyEncrypted: string | null;
  apiKeyHint: string | null;
  updatedAt: Date;
}

const DEFAULTS: StoredSettings = {
  enabled: false,
  provider: 'gemini',
  chatModel: 'gemini-2.5-flash',
  embeddingModel: 'gemini-embedding-001',
  embeddingDimensions: 768,
  apiKeyEncrypted: null,
  apiKeyHint: null,
  updatedAt: new Date(0),
};

export class PgAiSettingsService implements AiSettingsService {
  constructor(
    private readonly encryptionKey: string | undefined,
    private readonly providerFactory: (apiKey: string) => AiProvider = (key) => new GeminiClient(key),
    private readonly loadRow: () => Promise<StoredSettings | null> = async () => {
      const [row] = await getSaasDb()
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.id, SETTINGS_ID))
        .limit(1);
      return row ?? null;
    },
    private readonly saveRow: (values: StoredSettings & { updatedByAuthUserId: string }) => Promise<void> = async (
      values,
    ) => {
      await getSaasDb()
        .insert(aiSettings)
        .values({ id: SETTINGS_ID, ...values })
        .onConflictDoUpdate({ target: aiSettings.id, set: values });
    },
  ) {}

  private async current(): Promise<StoredSettings> {
    return (await this.loadRow()) ?? DEFAULTS;
  }

  async getSettings(): Promise<AiSettingsView> {
    const row = await this.current();
    return {
      enabled: row.enabled,
      provider: 'gemini',
      chatModel: row.chatModel,
      embeddingModel: row.embeddingModel,
      embeddingDimensions: row.embeddingDimensions,
      apiKeyConfigured: Boolean(row.apiKeyEncrypted),
      apiKeyHint: row.apiKeyHint,
      encryptionKeyConfigured: Boolean(this.encryptionKey),
      updatedAt: row.updatedAt.getTime() === 0 ? null : row.updatedAt.toISOString(),
    };
  }

  async updateSettings(input: UpdateAiSettingsInput, actorAuthUserId: string): Promise<AiSettingsView> {
    const current = await this.current();
    const next: StoredSettings = { ...current, updatedAt: new Date() };

    if (input.enabled !== undefined) next.enabled = input.enabled;
    if (input.chatModel !== undefined) next.chatModel = input.chatModel.trim();
    if (input.embeddingModel !== undefined) next.embeddingModel = input.embeddingModel.trim();
    if (input.embeddingDimensions !== undefined) {
      if (!(ALLOWED_EMBEDDING_DIMENSIONS as readonly number[]).includes(input.embeddingDimensions)) {
        throw new BadRequestError('Unsupported embedding size');
      }
      next.embeddingDimensions = input.embeddingDimensions;
    }

    if (input.apiKey === null) {
      next.apiKeyEncrypted = null;
      next.apiKeyHint = null;
    } else if (typeof input.apiKey === 'string') {
      const key = input.apiKey.trim();
      if (key.length < 20) throw new BadRequestError('That does not look like a Gemini API key');
      if (!this.encryptionKey) {
        throw new ServiceUnavailableError(
          'AI_SETTINGS_ENCRYPTION_KEY is not set on the server, so the API key cannot be stored.',
        );
      }
      next.apiKeyEncrypted = encryptSecret(key, this.encryptionKey);
      next.apiKeyHint = key.slice(-4);
    }

    if (next.enabled && !next.apiKeyEncrypted) {
      throw new BadRequestError('Add a Gemini API key before turning AI on');
    }

    await this.saveRow({ ...next, updatedByAuthUserId: actorAuthUserId });
    return this.getSettings();
  }

  private async apiKey(): Promise<string> {
    const row = await this.current();
    if (!row.apiKeyEncrypted) {
      throw new ServiceUnavailableError('No Gemini API key is configured yet.');
    }
    if (!this.encryptionKey) {
      throw new ServiceUnavailableError('AI_SETTINGS_ENCRYPTION_KEY is not set on the server.');
    }
    return decryptSecret(row.apiKeyEncrypted, this.encryptionKey);
  }

  async listModels() {
    const row = await this.current();
    if (!row.apiKeyEncrypted || !this.encryptionKey) {
      return {
        source: 'fallback' as const,
        chat: FALLBACK_CHAT_MODELS,
        embedding: FALLBACK_EMBEDDING_MODELS,
      };
    }
    try {
      const models = await this.providerFactory(await this.apiKey()).listModels();
      const chat = models.filter(
        (m) => m.supportedMethods.includes('generateContent') && m.id.startsWith('gemini'),
      );
      const embedding = models.filter((m) => m.supportedMethods.includes('embedContent'));
      return { source: 'live' as const, chat, embedding };
    } catch {
      return {
        source: 'fallback' as const,
        chat: FALLBACK_CHAT_MODELS,
        embedding: FALLBACK_EMBEDDING_MODELS,
      };
    }
  }

  async testConnection() {
    const row = await this.current();
    const provider = this.providerFactory(await this.apiKey());
    try {
      await provider.generateText({
        model: row.chatModel,
        systemInstruction: 'Reply with the single word OK.',
        history: [],
        userMessage: 'Ping',
        maxOutputTokens: 16,
      });
      const { vectors } = await provider.embedTexts({
        model: row.embeddingModel,
        texts: ['connection test'],
        taskType: 'RETRIEVAL_DOCUMENT',
        dimensions: row.embeddingDimensions,
      });
      const [vector] = vectors;
      if (!vector) throw new AiProviderError('The embedding model returned no vector.');
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError('The AI connection test failed.');
    }
    return {
      ok: true as const,
      chatModel: row.chatModel,
      embeddingModel: row.embeddingModel,
      dimensions: row.embeddingDimensions,
    };
  }

  async getRuntime(): Promise<RuntimeAi> {
    const row = await this.current();
    if (!row.enabled) {
      throw new ServiceUnavailableError('The doubt helper is turned off by the platform owner.');
    }
    return {
      provider: this.providerFactory(await this.apiKey()),
      chatModel: row.chatModel,
      embeddingModel: row.embeddingModel,
      embeddingDimensions: row.embeddingDimensions,
    };
  }
}
