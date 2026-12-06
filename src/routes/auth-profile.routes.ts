import { Hono } from 'hono';
import { z } from 'zod';
import { getEffectivePermissions, ROLES } from '../auth/roles.js';
import { okResponse, toDto } from '../lib/dto.js';
import { requireAuth } from '../middleware/auth.js';
import type { AppEnv } from '../types/hono.js';

const authProfileDto = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string(),
  image: z.string().nullable(),
  role: z.enum(ROLES),
  effectiveRoles: z.array(z.enum(ROLES)),
  permissions: z.array(z.string()),
  sessionExpiresAt: z.string(),
});

export function createAuthProfileRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * Returns the authenticated user's minimal profile, roles, and permissions.
   * Zero-Leak DTO: never exposes password hashes, session tokens, or internal tenant schema names.
   */
  routes.get('/me', requireAuth(), (c) => {
    const user = c.get('authUser')!;
    const session = c.get('authSession')!;

    const dto = toDto(authProfileDto, {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role,
      effectiveRoles: user.effectiveRoles,
      permissions: getEffectivePermissions(user.effectiveRoles),
      sessionExpiresAt: session.expiresAt.toISOString(),
    });

    return c.json(okResponse(dto), 200);
  });

  return routes;
}
