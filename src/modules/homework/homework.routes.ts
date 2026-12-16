import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { okResponse } from '../../lib/dto.js';
import { BadRequestError } from '../../lib/errors.js';
import { MAX_DOCUMENT_SIZE_BYTES } from '../../lib/upload-validation.js';
import { requireRoles, requireTenantSession } from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  createHomeworkSchema,
  listHomeworkQuerySchema,
  MAX_HOMEWORK_FILES,
  reviewSubmissionSchema,
  submitHomeworkSchema,
} from './homework.schemas.js';
import type { HomeworkActor, HomeworkService, HomeworkUpload } from './homework.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');

/**
 * Accepts JSON (no files) or multipart with `files` (repeatable), `submissionText`,
 * `keepFileIds` (repeatable) and `baseAttemptNumber`.
 */
async function readSubmission(c: Context<AppEnv>) {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('multipart/form-data')) {
    return { input: submitHomeworkSchema.parse(await c.req.json()), uploads: [] };
  }

  const form = await c.req.formData();
  const rawFiles = form.getAll('files');
  if (rawFiles.length > MAX_HOMEWORK_FILES) {
    throw new BadRequestError(`You can attach up to ${MAX_HOMEWORK_FILES} files`);
  }
  const uploads: HomeworkUpload[] = [];
  for (const file of rawFiles) {
    if (typeof file === 'string') throw new BadRequestError('"files" must contain uploaded files');
    uploads.push({
      fileName: file.name || 'homework-file',
      contentType: file.type || 'application/octet-stream',
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  const base = form.get('baseAttemptNumber');
  const input = submitHomeworkSchema.parse({
    submissionText: form.get('submissionText') ?? undefined,
    keepFileIds: form.getAll('keepFileIds'),
    baseAttemptNumber: base === null ? undefined : Number(base),
  });
  return { input, uploads };
}

/** Student side, mounted at `/api/v1/student/homework`. */
export function createStudentHomeworkRoutes(service: HomeworkService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireTenantSession(), requireRoles('STUDENT'));

  routes.get('/', async (c) => {
    const feed = await service.getStudentFeed(c.get('tenant')!, c.get('authUser')!.id);
    return c.json(okResponse(feed), 200);
  });

  routes.get('/files/:fileId/url', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const fileId = uuidSchema.parse(c.req.param('fileId'));
    const file = await service.getStudentFileUrl(c.get('tenant')!, c.get('authUser')!.id, fileId);
    return c.json(okResponse(file), 200);
  });

  routes.get('/:homeworkId/submission', async (c) => {
    const homeworkId = uuidSchema.parse(c.req.param('homeworkId'));
    const submission = await service.getStudentSubmission(
      c.get('tenant')!,
      c.get('authUser')!.id,
      homeworkId,
    );
    return c.json(okResponse(submission), 200);
  });

  routes.post(
    '/:homeworkId/submit',
    bodyLimit({
      maxSize: MAX_HOMEWORK_FILES * MAX_DOCUMENT_SIZE_BYTES + 256 * 1024,
      onError: () => {
        throw new BadRequestError('Files are too large. Each file can be up to 10 MB');
      },
    }),
    async (c) => {
      const homeworkId = uuidSchema.parse(c.req.param('homeworkId'));
      const { input, uploads } = await readSubmission(c);
      const submission = await service.submit(
        c.get('tenant')!,
        c.get('authUser')!.id,
        homeworkId,
        input,
        uploads,
      );
      return c.json(okResponse(submission), 200);
    },
  );

  return routes;
}

function actorFrom(c: Context<AppEnv>): HomeworkActor {
  const user = c.get('authUser')!;
  return {
    userId: user.id,
    effectiveRoles: user.effectiveRoles,
    departmentPermissions: user.departmentPermissions,
  };
}

/**
 * Teacher and admin side, mounted at `/api/v1/teachers/homework`.
 * The role check only opens the door: the service limits teachers to what they teach.
 */
export function createTeacherHomeworkRoutes(service: HomeworkService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use(
    '*',
    requireTenantSession(),
    requireRoles(
      'SCHOOL_ADMIN',
      'SUB_ADMIN',
      'ACADEMIC_COORDINATOR',
      'CLASS_TEACHER',
      'SUBJECT_TEACHER',
    ),
  );

  routes.get('/', async (c) => {
    const query = listHomeworkQuerySchema.parse(c.req.query());
    const result = await service.listHomework(c.get('tenant')!, query, actorFrom(c));
    return c.json(okResponse(result), 200);
  });

  routes.post('/', async (c) => {
    const body = createHomeworkSchema.parse(await c.req.json());
    const homework = await service.createHomework(c.get('tenant')!, body, actorFrom(c));
    return c.json(okResponse(homework), 201);
  });

  routes.get('/targets', async (c) => {
    const targets = await service.listTargets(c.get('tenant')!, actorFrom(c));
    return c.json(okResponse(targets), 200);
  });

  routes.get('/files/:fileId/url', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const fileId = uuidSchema.parse(c.req.param('fileId'));
    const file = await service.getTeacherFileUrl(c.get('tenant')!, fileId, actorFrom(c));
    return c.json(okResponse(file), 200);
  });

  routes.get('/:homeworkId', async (c) => {
    const homeworkId = uuidSchema.parse(c.req.param('homeworkId'));
    const detail = await service.getHomework(c.get('tenant')!, homeworkId, actorFrom(c));
    return c.json(okResponse(detail), 200);
  });

  routes.delete('/:homeworkId', async (c) => {
    const homeworkId = uuidSchema.parse(c.req.param('homeworkId'));
    const result = await service.deleteHomework(c.get('tenant')!, homeworkId, actorFrom(c));
    return c.json(okResponse(result), 200);
  });

  routes.get('/:homeworkId/submissions/:submissionId', async (c) => {
    const submission = await service.getSubmission(
      c.get('tenant')!,
      uuidSchema.parse(c.req.param('homeworkId')),
      uuidSchema.parse(c.req.param('submissionId')),
      actorFrom(c),
    );
    return c.json(okResponse(submission), 200);
  });

  routes.put('/:homeworkId/submissions/:submissionId/review', async (c) => {
    const submission = await service.reviewSubmission(
      c.get('tenant')!,
      uuidSchema.parse(c.req.param('homeworkId')),
      uuidSchema.parse(c.req.param('submissionId')),
      reviewSubmissionSchema.parse(await c.req.json()),
      actorFrom(c),
    );
    return c.json(okResponse(submission), 200);
  });

  return routes;
}
