import type { MiddlewareHandler } from 'hono';
import type { SessionResolver } from '../auth/auth.js';
import {
  FEE_BLOCKED_ROLES,
  hasAnyRole,
  hasPermission,
  type Permission,
  type Role,
} from '../auth/roles.js';
import { ForbiddenError, UnauthorizedError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { AppEnv } from '../types/hono.js';

/**
 * Reads Better Auth HttpOnly session cookie (if present) and attaches
 * `authUser` and `authSession` to the Hono request context.
 * Does not reject unauthenticated requests on its own.
 */
export function attachSessionMiddleware(
  sessionResolver: SessionResolver,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const resolved = await sessionResolver.getSession(c.req.raw.headers);
    if (resolved) {
      c.set('authUser', resolved.user);
      c.set('authSession', resolved.session);
    }
    await next();
  };
}

/**
 * Requires an active authenticated session (401 if missing, 403 if account deactivated).
 */
export function requireAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('authUser');
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!user.isActive) {
      throw new ForbiddenError('Your account has been deactivated. Please contact your school admin.');
    }
    await next();
  };
}

/**
 * Tier 1 Guard: Requires a platform-level SUPER_ADMIN (`role === 'SUPER_ADMIN'` and `tenantId === null`).
 */
export function requireSuperAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('authUser');
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!user.isActive || user.role !== 'SUPER_ADMIN' || user.tenantId !== null) {
      logger.warn(
        {
          requestId: c.get('requestId'),
          actorId: user.id,
          actorRole: user.role,
          path: c.req.path,
        },
        'Blocked non-SuperAdmin attempt on SaaS control plane',
      );
      throw new ForbiddenError('Super Admin access required');
    }
    await next();
  };
}

/**
 * Multi-Tenant Session Binding Guard:
 * Ensures the authenticated user belongs strictly to the resolved school tenant.
 * Prevents a user from School A replaying their session cookie against School B.
 */
export function requireTenantSession(options?: {
  allowSuperAdmin?: boolean;
}): MiddlewareHandler<AppEnv> {
  const allowSuperAdmin = options?.allowSuperAdmin ?? false;

  return async (c, next) => {
    const user = c.get('authUser');
    const tenant = c.get('tenant');

    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!user.isActive) {
      throw new ForbiddenError('Your account has been deactivated');
    }
    if (!tenant) {
      throw new ForbiddenError('School workspace context is required');
    }

    if (allowSuperAdmin && user.role === 'SUPER_ADMIN' && user.tenantId === null) {
      await next();
      return;
    }

    if (user.tenantId !== tenant.id) {
      logger.warn(
        {
          requestId: c.get('requestId'),
          actorId: user.id,
          actorRole: user.role,
          userTenantId: user.tenantId,
          targetTenantId: tenant.id,
          targetTenantSlug: tenant.slug,
          path: c.req.path,
        },
        'SECURITY: Blocked cross-tenant session access attempt',
      );
      throw new ForbiddenError('You do not have access to this school workspace');
    }

    await next();
  };
}

/**
 * RBAC Role Guard: allows request if user has at least one of the specified roles
 * (checks both primary role and secondary roles, e.g. Class Teacher + Subject Teacher).
 */
export function requireRoles(...allowedRoles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('authUser');
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!hasAnyRole(user.effectiveRoles, allowedRoles)) {
      logger.warn(
        {
          requestId: c.get('requestId'),
          actorId: user.id,
          effectiveRoles: user.effectiveRoles,
          requiredRoles: allowedRoles,
          path: c.req.path,
        },
        'RBAC: Denied route access due to insufficient role',
      );
      throw new ForbiddenError('You do not have permission to access this resource');
    }
    await next();
  };
}

/**
 * RBAC Permission Guard: checks fine-grained permission matrix.
 */
export function requirePermission(permission: Permission): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('authUser');
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!hasPermission(user.effectiveRoles, permission)) {
      logger.warn(
        {
          requestId: c.get('requestId'),
          actorId: user.id,
          effectiveRoles: user.effectiveRoles,
          requiredPermission: permission,
          path: c.req.path,
        },
        'RBAC: Denied route access due to missing permission',
      );
      throw new ForbiddenError('You do not have permission to perform this action');
    }
    await next();
  };
}

/**
 * Hard Bias-Free Fee Isolation Guard:
 * Explicitly blocks CLASS_TEACHER, SUBJECT_TEACHER, and STUDENT from ANY fee/finance endpoint,
 * even if a route is misconfigured.
 * - `admin_only`: Only SCHOOL_ADMIN
 * - `admin_or_parent`: SCHOOL_ADMIN or PARENT (parent routes still enforce child ownership)
 */
export function requireFeeAccess(
  mode: 'admin_only' | 'admin_or_parent',
): MiddlewareHandler<AppEnv> {
  const allowed: Role[] =
    mode === 'admin_only' ? ['SCHOOL_ADMIN'] : ['SCHOOL_ADMIN', 'PARENT'];

  return async (c, next) => {
    const user = c.get('authUser');
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }

    // Explicit hard block for teachers & students regardless of secondary roles
    const isHardBlocked =
      !user.effectiveRoles.includes('SCHOOL_ADMIN') &&
      !user.effectiveRoles.includes('PARENT') &&
      user.effectiveRoles.some((r) => FEE_BLOCKED_ROLES.has(r));

    if (isHardBlocked || !hasAnyRole(user.effectiveRoles, allowed)) {
      logger.warn(
        {
          requestId: c.get('requestId'),
          actorId: user.id,
          effectiveRoles: user.effectiveRoles,
          feeMode: mode,
          path: c.req.path,
        },
        'FEE_ISOLATION: Blocked unauthorized access to fee/finance endpoint',
      );
      throw new ForbiddenError('Fee and finance data is strictly restricted');
    }

    await next();
  };
}
