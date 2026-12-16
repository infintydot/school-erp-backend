import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse, toDto, toDtoList } from '../../lib/dto.js';
import { BadRequestError } from '../../lib/errors.js';
import { sanitizeFileName } from '../../lib/storage.js';
import {
  requireAnyPermission,
  requireImportantDelete,
  requireTenantSession,
} from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  MAX_DOCUMENT_SIZE_BYTES,
  presignedDocumentUrlDto,
  staffDocumentDto,
  updateStaffDocumentSchema,
  uploadStaffDocumentMetaSchema,
} from './staff-documents.schemas.js';
import { STAFF_DOC_MANAGER_PERMS, type StaffDocumentsService } from './staff-documents.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const dispositionQuerySchema = z.enum(['inline', 'attachment']).default('inline');

export function createStaffDocumentsRoutes(service: StaffDocumentsService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireTenantSession());
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });

  routes.get('/', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const docs = await service.listDocuments(tenant, staffId, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDtoList(staffDocumentDto, docs)), 200);
  });

  routes.post('/', bodyLimit({
    maxSize: MAX_DOCUMENT_SIZE_BYTES + 64 * 1024,
    onError: () => { throw new BadRequestError('File size exceeds the 10 MB limit'); },
  }), async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));

    const body = await c.req.parseBody();
    const rawFile = body.file;
    if (!(rawFile instanceof File)) {
      throw new BadRequestError('Multipart field "file" (PDF, PNG, JPG, or WEBP) is required');
    }

    const meta = uploadStaffDocumentMetaSchema.parse({
      documentType: typeof body.documentType === 'string' ? body.documentType : undefined,
      title: typeof body.title === 'string' ? body.title : undefined,
      documentNumberMasked:
        typeof body.documentNumberMasked === 'string' ? body.documentNumberMasked : undefined,
      remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
    });

    const arrayBuffer = await rawFile.arrayBuffer();
    const created = await service.uploadDocument(
      tenant,
      staffId,
      {
        fileName: rawFile.name || 'document',
        contentType: rawFile.type || 'application/octet-stream',
        bytes: new Uint8Array(arrayBuffer),
        documentType: meta.documentType,
        title: meta.title,
        documentNumberMasked: meta.documentNumberMasked,
        remarks: meta.remarks,
      },
      {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      },
    );

    return c.json(okResponse(toDto(staffDocumentDto, created)), 201);
  });

  routes.get('/:documentId/url', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const documentId = uuidSchema.parse(c.req.param('documentId'));
    const disposition = dispositionQuerySchema.parse(c.req.query('disposition') ?? 'inline');

    const result = await service.getDocumentPresignedUrl(
      tenant,
      staffId,
      documentId,
      { disposition, expiresInSeconds: 300 },
      {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      },
    );

    return c.json(okResponse(toDto(presignedDocumentUrlDto, result)), 200);
  });

  routes.get('/:documentId/download', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const staffId = uuidSchema.parse(c.req.param('staffId'));
    const documentId = uuidSchema.parse(c.req.param('documentId'));
    const disposition = dispositionQuerySchema.parse(c.req.query('disposition') ?? 'attachment');

    const downloaded = await service.downloadDocument(tenant, staffId, documentId, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });

    const safeName = sanitizeFileName(downloaded.fileName);
    c.header('Content-Type', downloaded.contentType);
    c.header('Content-Disposition', `${disposition}; filename="${safeName}"`);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    return c.body(downloaded.bytes.slice().buffer, 200);
  });

  routes.patch(
    '/:documentId',
    requireAnyPermission(...STAFF_DOC_MANAGER_PERMS),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const staffId = uuidSchema.parse(c.req.param('staffId'));
      const documentId = uuidSchema.parse(c.req.param('documentId'));
      const input = updateStaffDocumentSchema.parse(await c.req.json());

      const updated = await service.updateDocument(tenant, staffId, documentId, input, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(toDto(staffDocumentDto, updated)), 200);
    },
  );

  routes.delete(
    '/:documentId',
    requireImportantDelete(...STAFF_DOC_MANAGER_PERMS),
    async (c) => {
      const tenant = c.get('tenant')!;
      const user = c.get('authUser')!;
      const staffId = uuidSchema.parse(c.req.param('staffId'));
      const documentId = uuidSchema.parse(c.req.param('documentId'));

      const result = await service.deleteDocument(tenant, staffId, documentId, {
        userId: user.id,
        effectiveRoles: user.effectiveRoles,
        departmentPermissions: user.departmentPermissions,
      });
      return c.json(okResponse(result), 200);
    },
  );

  return routes;
}
