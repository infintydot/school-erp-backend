import { eq } from 'drizzle-orm';
import { getSaasDb } from '../../db/client.js';
import { schoolAiSettings, tenants } from '../../db/schemas/saas.schema.js';

export interface StoredSchoolAiSettings {
  tenantId: string;
  enabled: boolean;
  apiKeyEncrypted: string | null;
  apiKeyHint: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
  lastCheckedAt: Date | null;
  updatedAt: Date;
}

export type SchoolAiSettingsPatch = Partial<Omit<StoredSchoolAiSettings, 'tenantId' | 'updatedAt'>>;

/** Per-school key and switch. The Postgres version is used in the app; a memory version is used in tests. */
export interface SchoolAiSettingsStore {
  get(tenantId: string): Promise<StoredSchoolAiSettings | null>;
  list(): Promise<StoredSchoolAiSettings[]>;
  /** Writes only the given fields, so two owners changing different settings do not undo each other. */
  save(tenantId: string, patch: SchoolAiSettingsPatch, actorAuthUserId: string): Promise<void>;
  schoolExists(tenantId: string): Promise<boolean>;
}

export class PgSchoolAiSettingsStore implements SchoolAiSettingsStore {
  async get(tenantId: string) {
    const [row] = await getSaasDb()
      .select()
      .from(schoolAiSettings)
      .where(eq(schoolAiSettings.tenantId, tenantId))
      .limit(1);
    return row ?? null;
  }

  async list() {
    return getSaasDb().select().from(schoolAiSettings);
  }

  async save(tenantId: string, patch: SchoolAiSettingsPatch, actorAuthUserId: string) {
    const values = { ...patch, updatedByAuthUserId: actorAuthUserId, updatedAt: new Date() };
    await getSaasDb()
      .insert(schoolAiSettings)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({ target: schoolAiSettings.tenantId, set: values });
  }

  async schoolExists(tenantId: string) {
    const [row] = await getSaasDb().select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return Boolean(row);
  }
}

/** In-memory store used by the tests. Every school exists. */
export class MemorySchoolAiSettingsStore implements SchoolAiSettingsStore {
  rows = new Map<string, StoredSchoolAiSettings>();

  async get(tenantId: string) {
    return this.rows.get(tenantId) ?? null;
  }
  async list() {
    return [...this.rows.values()];
  }
  async save(tenantId: string, patch: SchoolAiSettingsPatch) {
    const current = this.rows.get(tenantId) ?? {
      tenantId,
      enabled: true,
      apiKeyEncrypted: null,
      apiKeyHint: null,
      lastCheckOk: null,
      lastCheckMessage: null,
      lastCheckedAt: null,
    };
    this.rows.set(tenantId, { ...current, ...patch, updatedAt: new Date() });
  }
  async schoolExists() {
    return true;
  }
}
