import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse, toDto, toDtoList } from '../../lib/dto.js';
import {
  requireAnyPermission,
  requireImportantDelete,
  requireRoles,
  requireTenantSession,
} from '../../middleware/auth.js';
import type { AppEnv } from '../../types/hono.js';
import {
  bulkApproveRequestsSchema,
  bulkStaffImportSchema,
  bulkStudentsImportSchema,
  createInviteSchema,
  listRequestsQuerySchema,
  onboardingInviteDto,
  onboardingRequestDto,
  publicInviteInfoDto,
  reviewOnboardingRequestSchema,
} from './onboarding.schemas.js';
import type { OnboardingService } from './onboarding.service.js';

const uuidSchema = z.string().uuid('Invalid UUID parameter');
const inviteCodeSchema = z.string().trim().min(4).max(32);

/**
 * Self-Service Onboarding Invites, Public Registration & CSV Bulk Import (`/api/v1/onboarding/*`).
 * - Public endpoints (`/invites/:code`, `/register/:code`) are tenant-resolved and require no cookie.
 * - Management endpoints enforce `SCHOOL_ADMIN` or `CLASS_TEACHER` RBAC.
 */
export function createOnboardingRoutes(service: OnboardingService): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  // --- Public Self-Service Endpoints (Tenant-Resolved, No Auth Required) ---

  routes.get('/invites/:code', async (c) => {
    const tenant = c.get('tenant')!;
    const code = inviteCodeSchema.parse(c.req.param('code'));
    const info = await service.getPublicInvite(tenant, code);
    return c.json(okResponse(toDto(publicInviteInfoDto, info)), 200);
  });

  routes.post('/register/:code', async (c) => {
    const tenant = c.get('tenant')!;
    const code = inviteCodeSchema.parse(c.req.param('code'));
    const rawBody = await c.req.json();
    const created = await service.registerViaInvite(tenant, code, rawBody);
    return c.json(okResponse(toDto(onboardingRequestDto, created)), 201);
  });

  // --- Authenticated Admin & Class Teacher Management Endpoints ---

  const managed = new Hono<AppEnv>();
  managed.use('*', requireTenantSession(), requireRoles('SCHOOL_ADMIN', 'SUB_ADMIN', 'CLASS_TEACHER'));

  managed.post('/invites', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = createInviteSchema.parse(await c.req.json());
    const invite = await service.createInvite(tenant, body, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDto(onboardingInviteDto, invite)), 201);
  });

  managed.get('/invites', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const list = await service.listInvites(tenant, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDtoList(onboardingInviteDto, list)), 200);
  });

  managed.patch('/invites/:inviteId/revoke', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const inviteId = uuidSchema.parse(c.req.param('inviteId'));
    const revoked = await service.revokeInvite(tenant, inviteId, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDto(onboardingInviteDto, revoked)), 200);
  });

  managed.delete(
    '/invites/:inviteId',
    requireImportantDelete('school:master:manage', 'school:students:manage', 'school:teachers:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const inviteId = uuidSchema.parse(c.req.param('inviteId'));
      const result = await service.deleteInvite(tenant, inviteId);
      return c.json(okResponse(result), 200);
    },
  );

  managed.get('/requests', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const query = listRequestsQuerySchema.parse(c.req.query());
    const rows = await service.listRequests(tenant, query, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDtoList(onboardingRequestDto, rows)), 200);
  });

  managed.patch('/requests/:requestId/review', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const requestId = uuidSchema.parse(c.req.param('requestId'));
    const body = reviewOnboardingRequestSchema.parse(await c.req.json());
    const updated = await service.reviewRequest(tenant, requestId, body, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(toDto(onboardingRequestDto, updated)), 200);
  });

  managed.post('/requests/bulk-approve', async (c) => {
    const tenant = c.get('tenant')!;
    const user = c.get('authUser')!;
    const body = bulkApproveRequestsSchema.parse(await c.req.json());
    const result = await service.bulkApproveRequests(tenant, body.requestIds, {
      userId: user.id,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: user.departmentPermissions,
    });
    return c.json(okResponse(result), 200);
  });

  // --- CSV Bulk Import Endpoints (SCHOOL_ADMIN Only) ---

  managed.post(
    '/bulk/staff',
    requireAnyPermission('school:master:manage', 'school:teachers:manage', 'school:hr:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = bulkStaffImportSchema.parse(await c.req.json());
      const result = await service.bulkImportStaff(tenant, body, c.get('authUser')!);
      return c.json(okResponse(result), 200);
    },
  );

  managed.post(
    '/bulk/students',
    requireAnyPermission('school:master:manage', 'school:students:manage'),
    async (c) => {
      const tenant = c.get('tenant')!;
      const body = bulkStudentsImportSchema.parse(await c.req.json());
      const result = await service.bulkImportStudents(tenant, body);
      return c.json(okResponse(result), 200);
    },
  );

  routes.route('/', managed);

  return routes;
}
