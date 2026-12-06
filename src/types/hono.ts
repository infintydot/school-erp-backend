import type { AuthenticatedSession, AuthenticatedUser } from '../auth/auth.js';
import type { TenantContext } from '../db/tenant/tenant-lookup.js';

export interface AppVariables {
  requestId: string;
  tenant?: TenantContext;
  authUser?: AuthenticatedUser;
  authSession?: AuthenticatedSession;
}

export interface AppEnv {
  Variables: AppVariables;
}
