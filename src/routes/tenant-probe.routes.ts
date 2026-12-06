import { Hono } from 'hono';
import { z } from 'zod';
import { okResponse, toDto } from '../lib/dto.js';
import { NotFoundError } from '../lib/errors.js';
import type { AppEnv } from '../types/hono.js';

/**
 * Public Tenant Branding DTO.
 * Strictly omits internal fields (`id`, `schemaName`, `planTier`, `status`)
 * following Zero-Leak DTO Payload Minimization.
 */
const publicTenantInfoDto = z.object({
  slug: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  timezone: z.string(),
  locale: z.string(),
  features: z.record(z.string(), z.boolean()),
});

export function createTenantProbeRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get('/info', (c) => {
    const tenant = c.get('tenant');
    if (!tenant) {
      throw new NotFoundError('School workspace not found');
    }

    return c.json(okResponse(toDto(publicTenantInfoDto, tenant)), 200);
  });

  return routes;
}
