import { eq } from 'drizzle-orm';
import { aiSettings } from '../../db/schemas/saas.schema.js';
import { getSaasDb } from '../../db/client.js';
import { AppError, BadRequestError, ForbiddenError, NotFoundError, ServiceUnavailableError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import {
  PgSchoolAiSettingsStore,
  type SchoolAiSettingsPatch,
  type SchoolAiSettingsStore,
  type StoredSchoolAiSettings,
} from './school-ai-settings.store.js';
import { decryptSecret, encryptSecret } from './secret-box.js';
import {
  CLAUDE_KEY_PREFIX,
  ClaudeClient,
  type AiModelInfo,
  type AiProvider,
} from './ai-provider.js';

const SETTINGS_ID = 'default';

/** Used only when the live model list cannot be fetched (no key yet, or the provider is down). */
export const FALLBACK_CHAT_MODELS: AiModelInfo[] = [{ id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5' }];

export interface AiSettingsView {
  enabled: boolean;
  provider: 'claude';
  chatModel: string;
  apiKeyConfigured: boolean;
  apiKeyHint: string | null;
  encryptionKeyConfigured: boolean;
  updatedAt: string | null;
}

export interface UpdateAiSettingsInput {
  enabled?: boolean;
  chatModel?: string;
  /** A new key to store. `null` removes the stored key. Omit to keep the current key. */
  apiKey?: string | null;
}

export interface RuntimeAi {
  provider: AiProvider;
  chatModel: string;
}

/** Which Claude key a school's AI calls use. */
export type AiKeySource = 'school' | 'platform' | 'none';

export interface SchoolAiSettingsView {
  tenantId: string;
  enabled: boolean;
  keySource: AiKeySource;
  apiKeyConfigured: boolean;
  apiKeyHint: string | null;
  /** The last time the school's own key was checked with Claude. */
  lastCheck: { ok: boolean; message: string; at: string } | null;
  updatedAt: string | null;
}

export interface UpdateSchoolAiSettingsInput {
  enabled?: boolean;
  /** A new key for this school. `null` removes it, so the school goes back to the platform's default key. */
  apiKey?: string | null;
}

export interface ConnectionTestResult {
  ok: true;
  chatModel: string;
}

export interface AiSettingsService {
  getSettings(): Promise<AiSettingsView>;
  updateSettings(input: UpdateAiSettingsInput, actorAuthUserId: string): Promise<AiSettingsView>;
  listModels(): Promise<{ source: 'live' | 'fallback'; chat: AiModelInfo[] }>;
  testConnection(): Promise<ConnectionTestResult>;
  getSchoolSettings(tenantId: string): Promise<SchoolAiSettingsView>;
  /** Settings for every school that has any. Schools without a row use the defaults from `getSchoolSettings`. */
  listSchoolSettings(): Promise<Map<string, SchoolAiSettingsView>>;
  updateSchoolSettings(
    tenantId: string,
    input: UpdateSchoolAiSettingsInput,
    actorAuthUserId: string,
  ): Promise<SchoolAiSettingsView>;
  /** Tests the key this school really uses (its own, or the platform's default). */
  testSchoolConnection(tenantId: string, actorAuthUserId: string): Promise<ConnectionTestResult>;
  /** Used by the school features. Throws a clear error when AI is off or not configured for this school. */
  getRuntime(tenantId: string): Promise<RuntimeAi>;
}

interface StoredSettings {
  enabled: boolean;
  provider: string;
  chatModel: string;
  /** Not used: notes are searched without AI. The columns are still required in the table. */
  embeddingModel: string;
  embeddingDimensions: number;
  apiKeyEncrypted: string | null;
  apiKeyHint: string | null;
  updatedAt: Date;
}

const DEFAULTS: StoredSettings = {
  enabled: false,
  provider: 'claude',
  chatModel: 'claude-haiku-5-5',
  embeddingModel: 'none',
  embeddingDimensions: 0,
  apiKeyEncrypted: null,
  apiKeyHint: null,
  updatedAt: new Date(0),
};

export class PgAiSettingsService implements AiSettingsService {
  constructor(
    private readonly encryptionKey: string | undefined,
    private readonly providerFactory: (apiKey: string) => AiProvider = (key) => new ClaudeClient(key),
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
    private readonly schools: SchoolAiSettingsStore = new PgSchoolAiSettingsStore(),
  ) {}

  private async current(): Promise<StoredSettings> {
    const row = (await this.loadRow()) ?? DEFAULTS;
    return {
      ...row,
      provider: DEFAULTS.provider,
      chatModel: row.chatModel.startsWith('claude-') ? row.chatModel : DEFAULTS.chatModel,
      ...(this.isClaudeKey(row.apiKeyEncrypted) ? {} : { apiKeyEncrypted: null, apiKeyHint: null }),
    };
  }

  private async school(tenantId: string): Promise<StoredSchoolAiSettings | null> {
    const row = await this.schools.get(tenantId);
    return row && this.withClaudeKeyOnly(row);
  }

  /** A key saved for the earlier provider counts as no key, so the owner is asked for a Claude key. */
  private withClaudeKeyOnly(row: StoredSchoolAiSettings): StoredSchoolAiSettings {
    if (this.isClaudeKey(row.apiKeyEncrypted)) return row;
    return {
      ...row,
      apiKeyEncrypted: null,
      apiKeyHint: null,
      lastCheckOk: null,
      lastCheckMessage: null,
      lastCheckedAt: null,
    };
  }

  private isClaudeKey(encrypted: string | null): boolean {
    if (!encrypted) return false;
    if (!this.encryptionKey) return true;
    try {
      return decryptSecret(encrypted, this.encryptionKey).startsWith(CLAUDE_KEY_PREFIX);
    } catch {
      // Unreadable is not the same as missing: `openKey` explains that it must be saved again.
      return true;
    }
  }

  async getSettings(): Promise<AiSettingsView> {
    const row = await this.current();
    return {
      enabled: row.enabled,
      provider: 'claude',
      chatModel: row.chatModel,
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

    if (input.apiKey === null) {
      next.apiKeyEncrypted = null;
      next.apiKeyHint = null;
    } else if (typeof input.apiKey === 'string') {
      Object.assign(next, await this.sealKey(input.apiKey));
    }

    await this.saveRow({ ...next, updatedByAuthUserId: actorAuthUserId });
    return this.getSettings();
  }

  /**
   * Checks a new key with Claude, then encrypts it. A key Claude refuses is never saved, so a typing
   * mistake cannot replace a working key.
   */
  private async sealKey(rawKey: string): Promise<{ apiKeyEncrypted: string; apiKeyHint: string }> {
    const key = rawKey.trim();
    if (!key.startsWith(CLAUDE_KEY_PREFIX) || key.length < 20) {
      throw new BadRequestError(`That does not look like a Claude API key. It starts with ${CLAUDE_KEY_PREFIX}`);
    }
    if (!this.encryptionKey) {
      throw new ServiceUnavailableError(
        'AI_SETTINGS_ENCRYPTION_KEY is not set on the server, so the API key cannot be stored.',
      );
    }
    try {
      await this.providerFactory(key).listModels();
    } catch (error) {
      const reason = error instanceof AppError ? error.message : 'The key could not be checked with Claude.';
      throw new BadRequestError(`The key was not saved. ${reason}`);
    }
    return { apiKeyEncrypted: encryptSecret(key, this.encryptionKey), apiKeyHint: key.slice(-4) };
  }

  private openKey(encrypted: string | null, missingMessage: string): string {
    if (!encrypted) throw new ForbiddenError(missingMessage);
    if (!this.encryptionKey) {
      throw new ServiceUnavailableError('AI_SETTINGS_ENCRYPTION_KEY is not set on the server.');
    }
    try {
      return decryptSecret(encrypted, this.encryptionKey);
    } catch (error) {
      // Happens when the server's encryption key was changed after the API key was saved.
      logger.error({ err: error }, 'A saved AI key could not be decrypted');
      throw new ServiceUnavailableError('The saved Claude API key cannot be read. The platform owner must save it again.');
    }
  }

  private async apiKey(): Promise<string> {
    return this.openKey((await this.current()).apiKeyEncrypted, 'No Claude API key is configured yet.');
  }

  async listModels() {
    const fallback = { source: 'fallback' as const, chat: FALLBACK_CHAT_MODELS };
    if (!(await this.current()).apiKeyEncrypted || !this.encryptionKey) return fallback;
    try {
      return { source: 'live' as const, chat: await this.providerFactory(await this.apiKey()).listModels() };
    } catch {
      return fallback;
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    return this.runConnectionTest(await this.current(), await this.apiKey());
  }

  private async runConnectionTest(row: StoredSettings, apiKey: string): Promise<ConnectionTestResult> {
    try {
      await this.providerFactory(apiKey).generateText({
        model: row.chatModel,
        systemInstruction: 'Reply with the single word OK.',
        history: [],
        userMessage: 'Ping',
        maxOutputTokens: 1024,
      });
    } catch (error) {
      if (error instanceof ServiceUnavailableError) throw error;
      const reason = error instanceof AppError ? error.message : 'Claude could not be reached.';
      throw new BadRequestError(`The connection test failed. ${reason}`);
    }
    return { ok: true, chatModel: row.chatModel };
  }

  private schoolView(
    tenantId: string,
    school: StoredSchoolAiSettings | null,
    platform: StoredSettings,
  ): SchoolAiSettingsView {
    return {
      tenantId,
      enabled: school?.enabled ?? true,
      keySource: school?.apiKeyEncrypted ? 'school' : platform.apiKeyEncrypted ? 'platform' : 'none',
      apiKeyConfigured: Boolean(school?.apiKeyEncrypted),
      apiKeyHint: school?.apiKeyHint ?? null,
      lastCheck:
        school?.lastCheckedAt && school.lastCheckOk !== null
          ? { ok: school.lastCheckOk, message: school.lastCheckMessage ?? '', at: school.lastCheckedAt.toISOString() }
          : null,
      updatedAt: school?.updatedAt.toISOString() ?? null,
    };
  }

  async getSchoolSettings(tenantId: string): Promise<SchoolAiSettingsView> {
    const [platform, school] = await Promise.all([this.current(), this.school(tenantId)]);
    return this.schoolView(tenantId, school, platform);
  }

  async listSchoolSettings(): Promise<Map<string, SchoolAiSettingsView>> {
    const [platform, rows] = await Promise.all([this.current(), this.schools.list()]);
    return new Map(rows.map((row) => [row.tenantId, this.schoolView(row.tenantId, this.withClaudeKeyOnly(row), platform)]));
  }

  async updateSchoolSettings(
    tenantId: string,
    input: UpdateSchoolAiSettingsInput,
    actorAuthUserId: string,
  ): Promise<SchoolAiSettingsView> {
    if (!(await this.schools.schoolExists(tenantId))) throw new NotFoundError('School not found');

    const patch: SchoolAiSettingsPatch = {};
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    if (input.apiKey === null) {
      Object.assign(patch, {
        apiKeyEncrypted: null,
        apiKeyHint: null,
        lastCheckOk: null,
        lastCheckMessage: null,
        lastCheckedAt: null,
      });
    } else if (typeof input.apiKey === 'string') {
      Object.assign(patch, await this.sealKey(input.apiKey), {
        lastCheckOk: true,
        lastCheckMessage: 'Claude accepted this key.',
        lastCheckedAt: new Date(),
      });
    }
    await this.schools.save(tenantId, patch, actorAuthUserId);
    return this.getSchoolSettings(tenantId);
  }

  private schoolKey(school: StoredSchoolAiSettings | null, platform: StoredSettings): string {
    return this.openKey(
      school?.apiKeyEncrypted ?? platform.apiKeyEncrypted,
      'No Claude API key is set for this school yet. The platform owner needs to add one.',
    );
  }

  async testSchoolConnection(tenantId: string, actorAuthUserId: string): Promise<ConnectionTestResult> {
    if (!(await this.schools.schoolExists(tenantId))) throw new NotFoundError('School not found');
    const [platform, school] = await Promise.all([this.current(), this.school(tenantId)]);
    const apiKey = this.schoolKey(school, platform);
    // The result is kept only for the school's own key. The default key is shared, so it has its own test.
    const record = async (ok: boolean, message: string) => {
      if (!school?.apiKeyEncrypted) return;
      await this.schools.save(
        tenantId,
        { lastCheckOk: ok, lastCheckMessage: message, lastCheckedAt: new Date() },
        actorAuthUserId,
      );
    };
    try {
      const result = await this.runConnectionTest(platform, apiKey);
      await record(true, 'Claude answers with this key.');
      return result;
    } catch (error) {
      await record(false, error instanceof AppError ? error.message : 'The AI connection test failed.');
      throw error;
    }
  }

  async getRuntime(tenantId: string): Promise<RuntimeAi> {
    const [platform, school] = await Promise.all([this.current(), this.school(tenantId)]);
    // 403, not 503: the apps show the reason for a 4xx, but replace a 5xx message with "try again shortly".
    if (!platform.enabled) {
      throw new ForbiddenError('AI help is turned off by the platform owner.');
    }
    if (school && !school.enabled) {
      throw new ForbiddenError('AI help is turned off for this school by the platform owner.');
    }
    return {
      provider: this.providerFactory(this.schoolKey(school, platform)),
      chatModel: platform.chatModel,
    };
  }
}
