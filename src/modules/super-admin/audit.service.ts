import { getSaasDb, type SaasDb } from '../../db/client.js';
import { globalAuditLogs } from '../../db/schemas/saas.schema.js';
import { logger } from '../../lib/logger.js';

export interface RecordGlobalAuditInput {
  tenantId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  resource: string;
  statusCode: number;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditLogger {
  record(entry: RecordGlobalAuditInput): Promise<void>;
}

/**
 * Writes platform-level security and administrative events into `saas_core.global_audit_logs`.
 * Failures are logged internally so audit writes never crash primary requests.
 */
export class PgGlobalAuditLogger implements AuditLogger {
  constructor(private readonly dbProvider: () => SaasDb = getSaasDb) {}

  async record(entry: RecordGlobalAuditInput): Promise<void> {
    try {
      const db = this.dbProvider();
      await db.insert(globalAuditLogs).values({
        tenantId: entry.tenantId ?? null,
        actorId: entry.actorId ?? null,
        actorRole: entry.actorRole ?? null,
        action: entry.action,
        resource: entry.resource,
        statusCode: entry.statusCode,
        ipAddress: entry.ipAddress ?? null,
        userAgent: entry.userAgent ?? null,
        requestId: entry.requestId ?? null,
        metadata: entry.metadata ?? {},
      });
    } catch (err) {
      logger.error({ err, action: entry.action }, 'Failed to persist global audit log');
    }
  }
}
