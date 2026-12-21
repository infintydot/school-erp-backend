import { AiUsageMeter } from './modules/ai-usage/ai-usage.meter.js';
import { AiOwnerService } from './modules/ai-usage/ai-usage.owner.js';
import { AiUsageService } from './modules/ai-usage/ai-usage.service.js';
import { AiSafetyService } from './modules/ai-safety/ai-safety.service.js';
import { PgAiUsageStore } from './modules/ai-usage/ai-usage.store.js';
import { Scalar } from '@scalar/hono-api-reference';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import {
  createBetterAuth,
  createBetterAuthSessionResolver,
  type BetterAuthInstance,
  type SessionResolver,
} from './auth/auth.js';
import { CachedSessionResolver } from './auth/session-cache.js';
import type { Env } from './config/env.js';
import { checkDbHealth as defaultCheckDbHealth } from './db/client.js';
import { PgTenantRepository, type TenantRepository } from './db/tenant/tenant-lookup.js';
import { buildOpenApiSpec } from './docs/openapi.spec.js';
import { attachSessionMiddleware } from './middleware/auth.js';
import { NeonObjectStorageService, type ObjectStorageService } from './lib/storage.js';
import { globalErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { clientIpKey, createRateLimiter, type RateLimitStore } from './middleware/rate-limit.js';
import { requestContextMiddleware } from './middleware/request-id.js';
import { securityHeadersMiddleware } from './middleware/security-headers.js';
import {
  PgFinanceService,
  type FinanceService,
} from './modules/finance/finance.service.js';
import {
  PgHomeworkService,
  type HomeworkService,
} from './modules/homework/homework.service.js';
import {
  PgOnboardingService,
  type OnboardingService,
} from './modules/onboarding/onboarding.service.js';
import {
  PgOperationsService,
  type OperationsService,
} from './modules/operations/operations.service.js';
import {
  PgPortalsService,
  type PortalsService,
} from './modules/portals/portals.service.js';
import {
  PgSchoolMasterService,
  type SchoolMasterService,
} from './modules/school-master/school-master.service.js';
import {
  PgStaffDocumentsService,
  type StaffDocumentsService,
} from './modules/staff-documents/staff-documents.service.js';
import {
  PgSuperAdminService,
  type SuperAdminService,
} from './modules/super-admin/super-admin.service.js';
import {
  PgTeachersService,
  type TeachersService,
} from './modules/teachers/teachers.service.js';
import { PgTimetableService, type TimetableService } from './modules/timetable/timetable.service.js';
import { createHealthRoutes } from './routes/health.routes.js';
import { createApiV1Routes } from './routes/index.js';
import { PgAiSettingsService, type AiSettingsService } from './modules/ai-doubts/ai-settings.service.js';
import { PgDoubtChatService, type DoubtChatService } from './modules/ai-doubts/doubt-chat.service.js';
import { PgKnowledgeService, type KnowledgeService } from './modules/ai-doubts/knowledge.service.js';
import type { AppEnv } from './types/hono.js';

export interface CreateAppDeps {
  env: Env;
  tenantRepository?: TenantRepository;
  superAdminService?: SuperAdminService;
  schoolMasterService?: SchoolMasterService;
  timetableService?: TimetableService;
  teachersService?: TeachersService;
  portalsService?: PortalsService;
  homeworkService?: HomeworkService;
  financeService?: FinanceService;
  operationsService?: OperationsService;
  onboardingService?: OnboardingService;
  objectStorageService?: ObjectStorageService;
  staffDocumentsService?: StaffDocumentsService;
  aiSettingsService?: AiSettingsService;
  knowledgeService?: KnowledgeService;
  doubtChatService?: DoubtChatService;
  aiUsageService?: AiUsageService;
  aiSafetyService?: AiSafetyService;
  aiOwnerService?: AiOwnerService;
  checkDbHealth?: () => Promise<{ ok: boolean; latencyMs: number }>;
  rateLimitStore?: RateLimitStore;
  auth?: BetterAuthInstance;
  sessionResolver?: SessionResolver;
}

export function createApp(deps: CreateAppDeps): Hono<AppEnv> {
  const { env } = deps;
  const app = new Hono<AppEnv>();

  const defaultTenantRepo = new PgTenantRepository();
  const tenantRepository = deps.tenantRepository ?? defaultTenantRepo;
  const superAdminService =
    deps.superAdminService ??
    new PgSuperAdminService({
      tenantRepository: tenantRepository instanceof PgTenantRepository ? tenantRepository : undefined,
    });
  const objectStorageService = deps.objectStorageService ?? new NeonObjectStorageService(env);
  const schoolMasterService =
    deps.schoolMasterService ?? new PgSchoolMasterService(undefined, objectStorageService);
  const staffDocumentsService =
    deps.staffDocumentsService ?? new PgStaffDocumentsService(objectStorageService);
  const timetableService = deps.timetableService ?? new PgTimetableService();
  const teachersService = deps.teachersService ?? new PgTeachersService();
  const portalsService = deps.portalsService ?? new PgPortalsService();
  const homeworkService = deps.homeworkService ?? new PgHomeworkService(objectStorageService);
  const financeService = deps.financeService ?? new PgFinanceService();
  const operationsService = deps.operationsService ?? new PgOperationsService();
  const aiSettingsService = deps.aiSettingsService ?? new PgAiSettingsService(env.AI_SETTINGS_ENCRYPTION_KEY);
  const aiUsageStore = new PgAiUsageStore();
  const aiUsageMeter = new AiUsageMeter(aiUsageStore);
  const aiUsageService = deps.aiUsageService ?? new AiUsageService(aiUsageStore);
  const aiOwnerService = deps.aiOwnerService ?? new AiOwnerService(aiUsageStore, aiSettingsService);
  const knowledgeService = deps.knowledgeService ?? new PgKnowledgeService(aiSettingsService, aiUsageMeter);
  const doubtChatService = deps.doubtChatService ?? new PgDoubtChatService(aiSettingsService, aiUsageMeter);
  const onboardingService =
    deps.onboardingService ?? new PgOnboardingService(schoolMasterService);
  const checkDbHealth = deps.checkDbHealth ?? defaultCheckDbHealth;
  const auth = deps.auth ?? (deps.sessionResolver ? undefined : createBetterAuth(env));
  const sessionCache = auth ? new CachedSessionResolver(createBetterAuthSessionResolver(auth)) : undefined;
  const sessionResolver = deps.sessionResolver ?? sessionCache ?? { getSession: async () => null };

  // 1. Request ID & structured Pino logging
  app.use('*', requestContextMiddleware());

  // 2. Enterprise Security Headers
  app.use('*', securityHeadersMiddleware(env.NODE_ENV === 'production'));

  // 2b. Lists shrink to about a fifth, which matters on a phone connection.
  app.use('/api/*', compress());

  // 3. Strict CORS (supports credentials for HttpOnly cookies)
  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return undefined;
        if (env.CORS_ORIGINS.includes(origin)) return origin;
        const base = env.APP_BASE_DOMAIN.toLowerCase();
        try {
          const url = new URL(origin);
          if (url.hostname.toLowerCase().endsWith(`.${base}`)) {
            return origin;
          }
        } catch {
          return undefined;
        }
        return undefined;
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Tenant-Slug'],
      exposeHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
      credentials: true,
      maxAge: 600,
    }),
  );

  // 4. Health checks (unthrottled for load balancers)
  app.route('/health', createHealthRoutes({ checkDbHealth }));

  // 4b. Interactive OpenAPI 3.1 Docs via Scalar (enabled in development & test; disabled in production)
  if (env.NODE_ENV !== 'production') {
    app.get('/openapi.json', (c) => c.json(buildOpenApiSpec(env.BETTER_AUTH_URL), 200));
    app.get(
      '/docs',
      Scalar({
        url: '/openapi.json',
        pageTitle: 'Schoster API Reference',
        theme: 'kepler',
      }),
    );
  }

  // 5. Strict Brute-Force Rate Limiting + Better Auth Endpoints (/api/auth/*)
  if (auth) {
    app.use(
      '/api/auth/*',
      createRateLimiter({
        windowMs: env.RATE_LIMIT_WINDOW_MS,
        maxRequests: env.AUTH_RATE_LIMIT_MAX_REQUESTS,
        keyPrefix: 'auth',
        store: deps.rateLimitStore,
      }),
    );

    app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
      const response = await auth.handler(c.req.raw);
      // Signing out, changing a password and similar must not leave a remembered session behind.
      if (c.req.method === 'POST' && !c.req.path.includes('/sign-in/')) sessionCache?.clear();
      return response;
    });
  }

  // 6. Session Hydration & Global API Rate Limiting for /api/v1/*
  app.use('/api/v1/*', attachSessionMiddleware(sessionResolver));
  app.use(
    '/api/v1/*',
    createRateLimiter({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      maxRequests: env.RATE_LIMIT_MAX_REQUESTS,
      keyPrefix: 'api',
      store: deps.rateLimitStore,
      // A whole school shares one Wi-Fi address, so signed-in people each get their own limit.
      keyGenerator: (c) => {
        const user = c.get('authUser');
        return user ? `user:${user.id}` : `ip:${clientIpKey(c)}`;
      },
    }),
  );

  // 7. Versioned API routes
  app.route(
    '/api/v1',
    createApiV1Routes({
      tenantRepository,
      superAdminService,
      schoolMasterService,
      timetableService,
      teachersService,
      portalsService,
      homeworkService,
      financeService,
      operationsService,
      onboardingService,
      staffDocumentsService,
      aiSettingsService,
      knowledgeService,
      doubtChatService,
      aiUsageService,
      aiSafetyService: deps.aiSafetyService ?? new AiSafetyService(),
      aiOwnerService,
      paymentWebhookSecret: env.PAYMENT_WEBHOOK_SECRET,
      baseDomain: env.APP_BASE_DOMAIN,
    }),
  );

  // 8. Zero-Leak Error & 404 Handlers
  app.onError(globalErrorHandler);
  app.notFound(notFoundHandler);

  return app;
}
