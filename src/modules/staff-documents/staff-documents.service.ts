import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { hasAnyPermission, type Permission, type Role } from '../../auth/roles.js';
import { staffDocuments, staffProfiles, tenantAuditLogs } from '../../db/schemas/tenant.schema.js';
import { withTenantDb } from '../../db/tenant/tenant-db.js';
import type { TenantContext } from '../../db/tenant/tenant-lookup.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { sanitizeFileName, type ObjectStorageService } from '../../lib/storage.js';
import { inferAndValidateDocumentType } from '../../lib/upload-validation.js';
import {
  STAFF_DOCUMENT_DEFAULT_TITLES,
  type StaffDocumentType,
  type UpdateStaffDocumentInput,
} from './staff-documents.schemas.js';

export interface StaffDocumentsActor {
  userId: string;
  effectiveRoles: readonly Role[];
  departmentPermissions?: readonly string[];
}

export interface UploadStaffDocumentInput {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
  documentType: StaffDocumentType;
  title?: string;
  documentNumberMasked?: string | null;
  remarks?: string | null;
}

export interface StaffDocumentsService {
  listDocuments(
    tenant: TenantContext,
    staffId: string,
    actor: StaffDocumentsActor,
  ): Promise<Array<typeof staffDocuments.$inferSelect>>;

  uploadDocument(
    tenant: TenantContext,
    staffId: string,
    input: UploadStaffDocumentInput,
    actor: StaffDocumentsActor,
  ): Promise<typeof staffDocuments.$inferSelect>;

  getDocumentPresignedUrl(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    options: { disposition?: 'inline' | 'attachment'; expiresInSeconds?: number },
    actor: StaffDocumentsActor,
  ): Promise<{
    id: string;
    fileName: string;
    contentType: string;
    url: string;
    expiresInSeconds: number;
  }>;

  downloadDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    actor: StaffDocumentsActor,
  ): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }>;

  updateDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    input: UpdateStaffDocumentInput,
    actor: StaffDocumentsActor,
  ): Promise<typeof staffDocuments.$inferSelect>;

  deleteDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    actor: StaffDocumentsActor,
  ): Promise<{ deleted: true; id: string }>;
}

export const STAFF_DOC_MANAGER_PERMS = [
  'school:master:manage',
  'school:teachers:manage',
  'school:hr:manage',
] as const satisfies readonly Permission[];

export class PgStaffDocumentsService implements StaffDocumentsService {
  constructor(private readonly storageService: ObjectStorageService) {}

  private async assertStaffAccess(
    db: Parameters<Parameters<typeof withTenantDb>[1]>[0],
    staffId: string,
    actor: StaffDocumentsActor,
  ) {
    const [staff] = await db
      .select({ id: staffProfiles.id, authUserId: staffProfiles.authUserId })
      .from(staffProfiles)
      .where(eq(staffProfiles.id, staffId))
      .limit(1);

    if (!staff) {
      throw new NotFoundError('Staff member not found');
    }

    const isManager = hasAnyPermission(
      actor.effectiveRoles,
      STAFF_DOC_MANAGER_PERMS,
      actor.departmentPermissions,
    );
    const isSelf = Boolean(staff.authUserId && staff.authUserId === actor.userId);

    if (!isManager && !isSelf) {
      throw new ForbiddenError('You do not have permission to access this staff member’s documents');
    }

    return staff;
  }

  async listDocuments(
    tenant: TenantContext,
    staffId: string,
    actor: StaffDocumentsActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      await this.assertStaffAccess(db, staffId, actor);
      return db
        .select()
        .from(staffDocuments)
        .where(eq(staffDocuments.staffId, staffId))
        .orderBy(desc(staffDocuments.createdAt));
    });
  }

  async uploadDocument(
    tenant: TenantContext,
    staffId: string,
    input: UploadStaffDocumentInput,
    actor: StaffDocumentsActor,
  ) {
    const contentType = inferAndValidateDocumentType(input.fileName, input.contentType, input.bytes);
    // Staff often name scans after their ID number. Keep that out of URLs and logs.
    const safeName = sanitizeFileName(input.documentType + '.' + (contentType.split('/')[1] ?? 'bin'));
    const title = input.title?.trim() || STAFF_DOCUMENT_DEFAULT_TITLES[input.documentType];

    // Confirm staff exists & actor is authorized before touching Neon Object Storage
    await withTenantDb(tenant.schemaName, async (db) => {
      await this.assertStaffAccess(db, staffId, actor);
    });

    const objectKey = `tenants/${tenant.slug}/staff/${staffId}/${input.documentType}/${crypto.randomUUID()}`;
    const uploaded = await this.storageService.uploadObject({
      key: objectKey,
      body: input.bytes,
      contentType,
      metadata: {
        tenant: tenant.slug,
        staff_id: staffId,
        document_type: input.documentType,
      },
    });

    try {
      return await withTenantDb(tenant.schemaName, async (db) => {
        const [created] = await db
          .insert(staffDocuments)
          .values({
            staffId,
            documentType: input.documentType,
            title,
            fileName: safeName,
            contentType,
            sizeBytes: uploaded.sizeBytes,
            bucketName: uploaded.bucket,
            objectKey: uploaded.key,
            documentNumberMasked: input.documentNumberMasked ?? null,
            verificationStatus: 'uploaded',
            remarks: input.remarks ?? null,
            uploadedByUserId: actor.userId,
          })
          .returning();

        await db.insert(tenantAuditLogs).values({
          actorId: actor.userId,
          actorRole: actor.effectiveRoles[0] ?? 'STAFF',
          action: 'staff_document.uploaded',
          entityType: 'staff_document',
          entityId: created!.id,
          metadata: {
            staffId,
            documentType: input.documentType,
            fileName: safeName,
            sizeBytes: uploaded.sizeBytes,
          },
        });

        return created!;
      });
    } catch (err) {
      await this.storageService.deleteObject(uploaded.key);
      throw err;
    }
  }

  async getDocumentPresignedUrl(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    options: { disposition?: 'inline' | 'attachment'; expiresInSeconds?: number },
    actor: StaffDocumentsActor,
  ) {
    const doc = await withTenantDb(tenant.schemaName, async (db) => {
      await this.assertStaffAccess(db, staffId, actor);
      const [row] = await db
        .select()
        .from(staffDocuments)
        .where(and(eq(staffDocuments.id, documentId), eq(staffDocuments.staffId, staffId)))
        .limit(1);
      if (!row) {
        throw new NotFoundError('Staff document not found');
      }
      return row;
    });

    const expiresInSeconds = options.expiresInSeconds ?? 300;
    const url = await this.storageService.getPresignedUrl({
      key: doc.objectKey,
      expiresInSeconds,
      fileName: doc.fileName,
      contentType: doc.contentType,
      disposition: options.disposition ?? 'inline',
    });

    return {
      id: doc.id,
      fileName: doc.fileName,
      contentType: doc.contentType,
      url,
      expiresInSeconds,
    };
  }

  async downloadDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    actor: StaffDocumentsActor,
  ) {
    const doc = await withTenantDb(tenant.schemaName, async (db) => {
      await this.assertStaffAccess(db, staffId, actor);
      const [row] = await db
        .select()
        .from(staffDocuments)
        .where(and(eq(staffDocuments.id, documentId), eq(staffDocuments.staffId, staffId)))
        .limit(1);
      if (!row) {
        throw new NotFoundError('Staff document not found');
      }
      return row;
    });

    const downloaded = await this.storageService.downloadObject(doc.objectKey);
    return {
      bytes: downloaded.bytes,
      fileName: doc.fileName,
      contentType: doc.contentType || downloaded.contentType,
    };
  }

  async updateDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    input: UpdateStaffDocumentInput,
    actor: StaffDocumentsActor,
  ) {
    return withTenantDb(tenant.schemaName, async (db) => {
      const [existing] = await db
        .select()
        .from(staffDocuments)
        .where(and(eq(staffDocuments.id, documentId), eq(staffDocuments.staffId, staffId)))
        .limit(1);
      if (!existing) {
        throw new NotFoundError('Staff document not found');
      }

      const [updated] = await db
        .update(staffDocuments)
        .set({
          ...(input.verificationStatus !== undefined
            ? { verificationStatus: input.verificationStatus }
            : {}),
          ...(input.documentType !== undefined ? { documentType: input.documentType } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.remarks !== undefined ? { remarks: input.remarks } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(staffDocuments.id, documentId), eq(staffDocuments.staffId, staffId)))
        .returning();

      await db.insert(tenantAuditLogs).values({
        actorId: actor.userId,
        actorRole: actor.effectiveRoles[0] ?? 'ADMIN',
        action: 'staff_document.updated',
        entityType: 'staff_document',
        entityId: documentId,
        metadata: {
          staffId,
          verificationStatus: updated!.verificationStatus,
        },
      });

      return updated!;
    });
  }

  async deleteDocument(
    tenant: TenantContext,
    staffId: string,
    documentId: string,
    actor: StaffDocumentsActor,
  ) {
    const removed = await withTenantDb(tenant.schemaName, async (db) => {
      const [deleted] = await db
        .delete(staffDocuments)
        .where(and(eq(staffDocuments.id, documentId), eq(staffDocuments.staffId, staffId)))
        .returning();
      if (!deleted) {
        throw new NotFoundError('Staff document not found');
      }

      await db.insert(tenantAuditLogs).values({
        actorId: actor.userId,
        actorRole: actor.effectiveRoles[0] ?? 'ADMIN',
        action: 'staff_document.deleted',
        entityType: 'staff_document',
        entityId: documentId,
        metadata: {
          staffId,
          fileName: deleted.fileName,
          documentType: deleted.documentType,
        },
      });

      return deleted;
    });

    await this.storageService.deleteObject(removed.objectKey);
    return { deleted: true as const, id: removed.id };
  }
}
