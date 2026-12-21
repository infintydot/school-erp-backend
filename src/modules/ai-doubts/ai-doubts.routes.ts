import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { BadRequestError } from '../../lib/errors.js';
import { requirePermission, requireRoles, requireSuperAdmin, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import { PgGlobalAuditLogger, type AuditLogger } from '../super-admin/audit.service.js';
import { extractActorMeta } from '../super-admin/super-admin.routes.js';
import type { TeachersActor } from '../teachers/teaching-access.js';
import {
  askDoubtSchema,
  createKnowledgeDocumentSchema,
  knowledgePdfFieldsSchema,
  subjectQuerySchema,
  updateAiSettingsSchema,
  updateSchoolAiSettingsSchema,
} from './ai-doubts.schemas.js';
import type { AiSettingsService } from './ai-settings.service.js';
import type { DoubtChatService } from './doubt-chat.service.js';
import { MAX_PDF_BYTES, type KnowledgeService } from './knowledge.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

function actorOf(c: Context<AppEnv>): TeachersActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

/**
 * Teacher side: `/api/v1/teachers/knowledge/*`
 * Subject teachers upload notes for their own subjects. The school admin can manage any subject.
 */
export function createKnowledgeRoutes(service: KnowledgeService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession());

  routes.get('/documents', requirePermission('ai_knowledge:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId } = subjectQuerySchema.parse(c.req.query());
    const documents = await service.listDocuments(tenant, actorOf(c), subjectId);
    return c.json(okResponse(documents), 200);
  });

  routes.post('/documents', requirePermission('ai_knowledge:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const body = createKnowledgeDocumentSchema.parse(await c.req.json());
    const created = await service.createDocument(tenant, actorOf(c), {
      ...body,
      classId: body.classId ?? null,
      docType: body.docType as never,
    });
    return c.json(okResponse(created), 201);
  });

  /** PDF upload: the text is read by Claude, then saved as a draft for the teacher to review. */
  routes.post(
    '/documents/pdf',
    requirePermission('ai_knowledge:manage'),
    bodyLimit({ maxSize: MAX_PDF_BYTES + 512 * 1024 }),
    async (c) => {
      const tenant = c.get('tenant')!;
      const form = await c.req.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') throw new BadRequestError('Attach a PDF file');
      if (file.type !== 'application/pdf') throw new BadRequestError('Only PDF files are accepted');
      if (file.size > MAX_PDF_BYTES) throw new BadRequestError('PDF must be 10 MB or smaller');
      const fields = knowledgePdfFieldsSchema.parse({
        subjectId: form.get('subjectId'),
        classId: form.get('classId') || null,
        chapter: form.get('chapter'),
        docType: form.get('docType'),
        title: form.get('title'),
      });
      const pdfBase64 = Buffer.from(await file.arrayBuffer()).toString('base64');
      const bodyText = await service.extractPdfText(tenant, actorOf(c), pdfBase64);
      const created = await service.createDocument(tenant, actorOf(c), {
        ...fields,
        classId: fields.classId ?? null,
        docType: fields.docType as never,
        bodyText,
        sourceFileName: file.name || 'upload.pdf',
      });
      return c.json(okResponse(created), 201);
    },
  );

  routes.post('/documents/:documentId/publish', requirePermission('ai_knowledge:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const documentId = uuidSchema.parse(c.req.param('documentId'));
    const published = await service.publishDocument(tenant, actorOf(c), documentId);
    return c.json(okResponse(published), 200);
  });

  routes.post('/documents/:documentId/archive', requirePermission('ai_knowledge:manage'), async (c) => {
    const tenant = c.get('tenant')!;
    const documentId = uuidSchema.parse(c.req.param('documentId'));
    const archived = await service.archiveDocument(tenant, actorOf(c), documentId);
    return c.json(okResponse(archived), 200);
  });

  routes.get('/insights', requirePermission('ai_insights:read'), async (c) => {
    const tenant = c.get('tenant')!;
    const { subjectId } = subjectQuerySchema.parse(c.req.query());
    const insights = await service.getInsights(tenant, actorOf(c), subjectId);
    return c.json(okResponse(insights), 200);
  });

  return routes;
}

/**
 * Student side: `/api/v1/student/ai-doubts/*`
 */
export function createDoubtChatRoutes(service: DoubtChatService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('STUDENT'));

  routes.get('/history', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const { subjectId } = subjectQuerySchema.parse(c.req.query());
    const messages = await service.getHistory(tenant, user.id, subjectId);
    return c.json(okResponse(messages), 200);
  });

  routes.get('/today', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    return c.json(okResponse(await service.getToday(tenant, user.id)), 200);
  });

  routes.post('/messages', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = askDoubtSchema.parse(await c.req.json());
    const result = await service.ask(tenant, user.id, body);
    return c.json(okResponse(result), 200);
  });

  routes.post('/messages/:messageId/escalate', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const messageId = uuidSchema.parse(c.req.param('messageId'));
    const result = await service.escalate(tenant, user.id, messageId);
    return c.json(okResponse(result), 200);
  });

  return routes;
}

/**
 * Platform owner side: `/api/v1/super-admin/ai/*`. Only the SUPER_ADMIN can read or change these.
 * API keys are accepted on write and never returned. Every change is written to the audit log, without the key.
 */
export function createAiSettingsRoutes(
  service: AiSettingsService,
  audit: AuditLogger = new PgGlobalAuditLogger(),
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireSuperAdmin());

  routes.get('/settings', async (c) => {
    return c.json(okResponse(await service.getSettings()), 200);
  });

  routes.put('/settings', async (c) => {
    const user = c.get('authUser')!;
    const { apiKey, ...changes } = updateAiSettingsSchema.parse(await c.req.json());
    const settings = await service.updateSettings({ ...changes, apiKey }, user.id);
    await audit.record({
      ...extractActorMeta(c),
      action: 'AI_PLATFORM_SETTINGS_UPDATED',
      resource: 'ai-settings',
      statusCode: 200,
      metadata: { ...changes, ...keyChange(apiKey) },
    });
    return c.json(okResponse(settings), 200);
  });

  routes.get('/models', async (c) => {
    return c.json(okResponse(await service.listModels()), 200);
  });

  routes.post('/test', async (c) => {
    return c.json(okResponse(await service.testConnection()), 200);
  });

  routes.put('/schools/:tenantId/settings', async (c) => {
    const tenantId = uuidSchema.parse(c.req.param('tenantId'));
    const { enabled, apiKey } = updateSchoolAiSettingsSchema.parse(await c.req.json());
    const settings = await service.updateSchoolSettings(tenantId, { enabled, apiKey }, c.get('authUser')!.id);
    await audit.record({
      ...extractActorMeta(c),
      tenantId,
      action: 'AI_SCHOOL_SETTINGS_UPDATED',
      resource: `ai-settings/${tenantId}`,
      statusCode: 200,
      metadata: { ...(enabled === undefined ? {} : { enabled }), ...keyChange(apiKey) },
    });
    return c.json(okResponse(settings), 200);
  });

  routes.post('/schools/:tenantId/test', async (c) => {
    const tenantId = uuidSchema.parse(c.req.param('tenantId'));
    return c.json(okResponse(await service.testSchoolConnection(tenantId, c.get('authUser')!.id)), 200);
  });

  return routes;
}

/** What happened to a key, for the audit log. The key itself is never logged. */
function keyChange(apiKey: string | null | undefined): { apiKey?: 'saved' | 'removed' } {
  if (apiKey === undefined) return {};
  return { apiKey: apiKey === null ? 'removed' : 'saved' };
}
