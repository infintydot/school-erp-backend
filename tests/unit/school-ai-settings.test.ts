import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ServiceUnavailableError } from '../../src/lib/errors.js';
import { AiProviderError, type AiProvider } from '../../src/modules/ai-doubts/ai-provider.js';
import { PgAiSettingsService } from '../../src/modules/ai-doubts/ai-settings.service.js';
import { encryptSecret } from '../../src/modules/ai-doubts/secret-box.js';
import { MemorySchoolAiSettingsStore } from '../../src/modules/ai-doubts/school-ai-settings.store.js';

const SCHOOL = '11111111-1111-4111-8111-111111111111';
const OTHER_SCHOOL = '22222222-2222-4222-8222-222222222222';
const PLATFORM_KEY = 'sk-ant-test-platform-key-000000-aaaa';
const SCHOOL_KEY = 'sk-ant-test-school-key-00000000-bbbb';
const REFUSED_KEY = 'sk-ant-test-refused-key-0000000-cccc';

/** Remembers which key each client was made with, so the tests can see which key a school really uses. */
function setup(encryptionKey: string | undefined = randomBytes(32).toString('base64')) {
  let row: Record<string, unknown> | null = null;
  let lastKey = '';
  const down = { answers: false, network: false };
  const schools = new MemorySchoolAiSettingsStore();
  const provider = (key: string): AiProvider => {
    lastKey = key;
    const usage = { inputTokens: 1, outputTokens: 1, estimated: false };
    return {
      listModels: async () => {
        if (key === REFUSED_KEY) throw new AiProviderError('AI provider error: API key not valid.');
        return [];
      },
      generateText: async () => {
        if (down.network) throw new ServiceUnavailableError('The AI service could not be reached. Please try again.');
        if (down.answers) throw new AiProviderError('AI provider error: model not found.');
        return { text: 'OK', usage };
      },
      answerStudent: async () => ({ category: 'ok' as const, text: 'OK', usage }),
      extractPdfText: async () => ({ text: '', usage }),
    };
  };
  const service = new PgAiSettingsService(
    encryptionKey,
    provider,
    async () => row as never,
    async (values) => {
      row = { ...values };
    },
    schools,
  );
  return { service, schools, down, keyInUse: () => lastKey, setRow: (next: Record<string, unknown>) => void (row = next) };
}

describe('AI key and switch per school', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await t.service.updateSettings({ enabled: true, apiKey: PLATFORM_KEY }, 'owner');
  });

  it('uses the platform key until the school gets its own, and never mixes schools up', async () => {
    expect(await t.service.getSchoolSettings(SCHOOL)).toMatchObject({ enabled: true, keySource: 'platform' });
    await t.service.getRuntime(SCHOOL);
    expect(t.keyInUse()).toBe(PLATFORM_KEY);

    const saved = await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    expect(saved).toMatchObject({ keySource: 'school', apiKeyHint: 'bbbb', lastCheck: { ok: true } });
    await t.service.getRuntime(SCHOOL);
    expect(t.keyInUse()).toBe(SCHOOL_KEY);
    await t.service.getRuntime(OTHER_SCHOOL);
    expect(t.keyInUse()).toBe(PLATFORM_KEY);
  });

  it('stores the school key encrypted and never returns it', async () => {
    const view = await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    expect(JSON.stringify(view)).not.toContain(SCHOOL_KEY);
    expect(JSON.stringify(t.schools.rows.get(SCHOOL))).not.toContain(SCHOOL_KEY);
  });

  it('keeps the working key when Claude refuses the new one', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    await expect(t.service.updateSchoolSettings(SCHOOL, { apiKey: REFUSED_KEY }, 'owner')).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('The key was not saved.'),
    });
    await t.service.getRuntime(SCHOOL);
    expect(t.keyInUse()).toBe(SCHOOL_KEY);
  });

  it('goes back to the platform key when the school key is removed', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    const view = await t.service.updateSchoolSettings(SCHOOL, { apiKey: null }, 'owner');
    expect(view).toMatchObject({ keySource: 'platform', apiKeyHint: null, lastCheck: null });
    await t.service.getRuntime(SCHOOL);
    expect(t.keyInUse()).toBe(PLATFORM_KEY);
  });

  it('turns AI off for one school only, and keeps its key for when it is turned on again', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    await t.service.updateSchoolSettings(SCHOOL, { enabled: false }, 'owner');
    await expect(t.service.getRuntime(SCHOOL)).rejects.toMatchObject({
      statusCode: 403,
      message: 'AI help is turned off for this school by the platform owner.',
    });
    await expect(t.service.getRuntime(OTHER_SCHOOL)).resolves.toBeDefined();
    expect(await t.service.updateSchoolSettings(SCHOOL, { enabled: true }, 'owner')).toMatchObject({
      enabled: true,
      keySource: 'school',
    });
  });

  describe('AI settings defaults', () => {
    it('uses the currently recommended chat model when no settings are saved', async () => {
      const { service } = setup();
      await expect(service.getSettings()).resolves.toMatchObject({ chatModel: 'claude-haiku-5-5' });
    });
  });

  it('lets the platform switch stop every school, including one with its own key', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    await t.service.updateSettings({ enabled: false }, 'owner');
    await expect(t.service.getRuntime(SCHOOL)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('works with school keys only, and says so when a school has no key at all', async () => {
    await t.service.updateSettings({ apiKey: null }, 'owner');
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    await expect(t.service.getRuntime(SCHOOL)).resolves.toBeDefined();
    await expect(t.service.getRuntime(OTHER_SCHOOL)).rejects.toMatchObject({
      message: expect.stringContaining('No Claude API key is set for this school'),
    });
    expect((await t.service.getSchoolSettings(OTHER_SCHOOL)).keySource).toBe('none');
  });

  it('ignores keys and models saved for the earlier provider, and asks for a Claude key', async () => {
    const encryptionKey = randomBytes(32).toString('base64');
    const old = setup(encryptionKey);
    const oldKey = { apiKeyEncrypted: encryptSecret('AIzaSy-old-google-key-123456', encryptionKey), apiKeyHint: '3456' };
    old.setRow({
      enabled: true, provider: 'gemini', chatModel: 'gemini-3.5-flash-lite', embeddingModel: 'gemini-embedding-001',
      embeddingDimensions: 768, updatedAt: new Date(), ...oldKey,
    });
    await old.schools.save(SCHOOL, { ...oldKey, lastCheckOk: true, lastCheckMessage: 'ok', lastCheckedAt: new Date() }, 'owner');
    expect(await old.service.getSettings()).toMatchObject({ chatModel: 'claude-haiku-5-5', apiKeyConfigured: false, apiKeyHint: null });
    expect(await old.service.getSchoolSettings(SCHOOL)).toMatchObject({ keySource: 'none', lastCheck: null });
    expect((await old.service.listSchoolSettings()).get(SCHOOL)).toMatchObject({ keySource: 'none' });
    await expect(old.service.getRuntime(SCHOOL)).rejects.toMatchObject({ statusCode: 403 });
    await old.service.updateSettings({ apiKey: PLATFORM_KEY }, 'owner');
    await old.service.getRuntime(SCHOOL);
    expect(old.keyInUse()).toBe(PLATFORM_KEY);
  });

  it('refuses a key that is not a Claude key', async () => {
    await expect(t.service.updateSettings({ apiKey: 'AIzaSy-a-google-key-1234567890' }, 'owner')).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('does not look like a Claude API key'),
    });
  });

  it('remembers the last connection test of the school key', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    t.down.answers = true;
    await expect(t.service.testSchoolConnection(SCHOOL, 'owner')).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('model not found'),
    });
    expect((await t.service.getSchoolSettings(SCHOOL)).lastCheck).toMatchObject({ ok: false });
    t.down.answers = false;
    await t.service.testSchoolConnection(SCHOOL, 'owner');
    expect((await t.service.getSchoolSettings(SCHOOL)).lastCheck).toMatchObject({ ok: true });
  });

  it('keeps network failures as service-unavailable errors', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    t.down.network = true;
    await expect(t.service.testSchoolConnection(SCHOOL, 'owner')).rejects.toMatchObject({
      statusCode: 503,
      message: 'The AI service could not be reached. Please try again.',
    });
    expect((await t.service.getSchoolSettings(SCHOOL)).lastCheck).toMatchObject({ ok: false });
  });

  it('explains when the server encryption key was changed after the key was saved', async () => {
    await t.service.updateSchoolSettings(SCHOOL, { apiKey: SCHOOL_KEY }, 'owner');
    const other = setup();
    await other.service.updateSettings({ enabled: true }, 'owner');
    other.schools.rows = t.schools.rows;
    await expect(other.service.getRuntime(SCHOOL)).rejects.toMatchObject({
      statusCode: 503,
      message: expect.stringContaining('must save it again'),
    });
  });
});
