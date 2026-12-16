import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { openAPI } from 'better-auth/plugins';
import type { Env } from '../config/env.js';
import { getSaasDb, type SaasDb } from '../db/client.js';
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
} from '../db/schemas/saas.schema.js';
import {
  getEffectiveRoles,
  isValidRole,
  isValidSubAdminGrant,
  type Role,
} from './roles.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
  role: Role;
  secondaryRoles: Role[];
  effectiveRoles: Role[];
  departmentPermissions?: string[];
  tenantId: string | null;
  isActive: boolean;
}

export interface AuthenticatedSession {
  id: string;
  expiresAt: Date;
}

export interface ResolvedAuthContext {
  user: AuthenticatedUser;
  session: AuthenticatedSession;
}

export interface SessionResolver {
  getSession(headers: Headers): Promise<ResolvedAuthContext | null>;
}

/**
 * Creates the Better Auth instance backed by Neon PostgreSQL (`saas_core` schema)
 * with strict HttpOnly, Secure, SameSite cookie settings (Zero-Leak Frontend).
 */
export function createBetterAuth(env: Env, db: SaasDb = getSaasDb()) {
  const isProd = env.NODE_ENV === 'production';

  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    plugins: [
      openAPI({
        disableDefaultReference: isProd,
      }),
    ],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'STUDENT',
          input: false, // Never allow self-assignment of role via public sign-up payload
        },
        secondaryRoles: {
          type: 'string[]',
          required: false,
          defaultValue: [],
          input: false,
        },
        departmentPermissions: {
          type: 'string[]',
          required: false,
          defaultValue: [],
          input: false,
        },
        tenantId: {
          type: 'string',
          required: false,
          defaultValue: null,
          input: false, // Never allow self-assignment of tenantId
        },
        isActive: {
          type: 'boolean',
          required: false,
          defaultValue: true,
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh session token daily
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5, // 5-minute signed cookie cache to reduce DB hits
      },
    },
    trustedOrigins: (request) => {
      const origin = request?.headers.get('origin');
      if (!origin) return env.CORS_ORIGINS;
      if (env.CORS_ORIGINS.includes(origin)) return env.CORS_ORIGINS;
      try {
        const parsed = new URL(origin);
        if (parsed.hostname.toLowerCase().endsWith(`.${env.APP_BASE_DOMAIN.toLowerCase()}`)) {
          return [...env.CORS_ORIGINS, origin];
        }
      } catch {
        // Ignore malformed Origin header
      }
      return env.CORS_ORIGINS;
    },
    advanced: {
      cookiePrefix: 'schoolerp',
      useSecureCookies: isProd,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        path: '/',
      },
    },
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

/**
 * Wraps Better Auth's `api.getSession` into a clean, typed SessionResolver
 * that can be easily mocked in unit/integration tests.
 */
export function createBetterAuthSessionResolver(auth: BetterAuthInstance): SessionResolver {
  return {
    async getSession(headers: Headers): Promise<ResolvedAuthContext | null> {
      const result = await auth.api.getSession({ headers });
      if (!result || !result.user || !result.session) {
        return null;
      }

      const rawUser = result.user as Record<string, unknown>;
      const rawRole = typeof rawUser.role === 'string' && isValidRole(rawUser.role)
        ? rawUser.role
        : 'STUDENT';
      const rawSecondary = Array.isArray(rawUser.secondaryRoles)
        ? rawUser.secondaryRoles.filter((r): r is Role => typeof r === 'string' && isValidRole(r))
        : [];
      const rawDepartmentPermissions = Array.isArray(rawUser.departmentPermissions)
        ? rawUser.departmentPermissions.filter(
            (d): d is string => typeof d === 'string' && isValidSubAdminGrant(d),
          )
        : [];
      const effectiveRoles = getEffectiveRoles(rawRole, rawSecondary);

      return {
        user: {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name,
          image: result.user.image ?? null,
          role: rawRole,
          secondaryRoles: rawSecondary,
          effectiveRoles,
          departmentPermissions: rawDepartmentPermissions,
          tenantId: typeof rawUser.tenantId === 'string' ? rawUser.tenantId : null,
          isActive: rawUser.isActive !== false,
        },
        session: {
          id: result.session.id,
          expiresAt: new Date(result.session.expiresAt),
        },
      };
    },
  };
}
