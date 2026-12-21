import { createAiUsageAdminRoutes, createSchoolAiRoutes, createTeacherAiRoutes } from '../modules/ai-usage/ai-usage.routes.js';
import {
  createParentAiSafetyRoutes,
  createStaffAiSafetyRoutes,
  createStudentAiSafetyRoutes,
} from '../modules/ai-safety/ai-safety.routes.js';
import type { AiSafetyService } from '../modules/ai-safety/ai-safety.service.js';
import type { AiOwnerService } from '../modules/ai-usage/ai-usage.owner.js';
import type { AiUsageService } from '../modules/ai-usage/ai-usage.service.js';
import { Hono } from 'hono';
import type { TenantRepository } from '../db/tenant/tenant-lookup.js';
import { createTenantResolver } from '../middleware/tenant-resolver.js';
import {
  createFinanceRoutes,
  createFinanceWebhookRoutes,
  createParentFeeRoutes,
} from '../modules/finance/finance.routes.js';
import type { FinanceService } from '../modules/finance/finance.service.js';
import {
  createStudentHomeworkRoutes,
  createTeacherHomeworkRoutes,
} from '../modules/homework/homework.routes.js';
import type { HomeworkService } from '../modules/homework/homework.service.js';
import {
  createAiSettingsRoutes,
  createDoubtChatRoutes,
  createKnowledgeRoutes,
} from '../modules/ai-doubts/ai-doubts.routes.js';
import type { AiSettingsService } from '../modules/ai-doubts/ai-settings.service.js';
import type { DoubtChatService } from '../modules/ai-doubts/doubt-chat.service.js';
import type { KnowledgeService } from '../modules/ai-doubts/knowledge.service.js';
import { createOnboardingRoutes } from '../modules/onboarding/onboarding.routes.js';
import type { OnboardingService } from '../modules/onboarding/onboarding.service.js';
import {
  createOperationsRoutes,
  createParentBusRoutes,
} from '../modules/operations/operations.routes.js';
import type { OperationsService } from '../modules/operations/operations.service.js';
import {
  createParentPortalRoutes,
  createStudentPortalRoutes,
  createTeacherPortalFeederRoutes,
} from '../modules/portals/portals.routes.js';
import type { PortalsService } from '../modules/portals/portals.service.js';
import { createSchoolMasterRoutes } from '../modules/school-master/school-master.routes.js';
import type { SchoolMasterService } from '../modules/school-master/school-master.service.js';
import { createStaffDocumentsRoutes } from '../modules/staff-documents/staff-documents.routes.js';
import type { StaffDocumentsService } from '../modules/staff-documents/staff-documents.service.js';
import { createSuperAdminRoutes } from '../modules/super-admin/super-admin.routes.js';
import type { SuperAdminService } from '../modules/super-admin/super-admin.service.js';
import { createTeachersRoutes } from '../modules/teachers/teachers.routes.js';
import type { TeachersService } from '../modules/teachers/teachers.service.js';
import { createTimetableRoutes } from '../modules/timetable/timetable.routes.js';
import type { TimetableService } from '../modules/timetable/timetable.service.js';
import type { AppEnv } from '../types/hono.js';
import { createAuthProfileRoutes } from './auth-profile.routes.js';
import { createTenantProbeRoutes } from './tenant-probe.routes.js';

export interface ApiV1Deps {
  tenantRepository: TenantRepository;
  superAdminService: SuperAdminService;
  schoolMasterService: SchoolMasterService;
  timetableService: TimetableService;
  teachersService: TeachersService;
  portalsService: PortalsService;
  homeworkService: HomeworkService;
  financeService: FinanceService;
  operationsService: OperationsService;
  onboardingService: OnboardingService;
  staffDocumentsService: StaffDocumentsService;
  aiSettingsService: AiSettingsService;
  knowledgeService: KnowledgeService;
  doubtChatService: DoubtChatService;
  aiUsageService: AiUsageService;
  aiSafetyService: AiSafetyService;
  aiOwnerService: AiOwnerService;
  paymentWebhookSecret: string;
  baseDomain: string;
}

export function createApiV1Routes(deps: ApiV1Deps): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  // Authenticated profile route (works for both Super Admin and Tenant users)
  api.route('/auth', createAuthProfileRoutes());

  // Tier 1: Master SaaS Control Panel (Super Admin only — no tenant resolution needed)
  api.route('/super-admin', createSuperAdminRoutes(deps.superAdminService));
  api.route('/super-admin/ai', createAiSettingsRoutes(deps.aiSettingsService));
  api.route('/super-admin/ai/usage', createAiUsageAdminRoutes(deps.aiOwnerService));

  const tenantResolver = createTenantResolver({
    repository: deps.tenantRepository,
    baseDomain: deps.baseDomain,
  });

  // Tenant-scoped routes (every route here enforces isolated school workspace resolution)
  const tenantScoped = new Hono<AppEnv>();
  tenantScoped.use('*', tenantResolver);
  tenantScoped.route('/tenant', createTenantProbeRoutes());

  // Server-to-server Payment Gateway Webhooks (HMAC-SHA256 authenticated — mounted before cookie-session routes)
  tenantScoped.route(
    '/fees/webhooks',
    createFinanceWebhookRoutes(deps.financeService, deps.paymentWebhookSecret),
  );

  // Self-Service Onboarding Invites (Public /invites/:code & /register/:code + Authenticated Approvals & CSV Bulk Import)
  tenantScoped.route('/onboarding', createOnboardingRoutes(deps.onboardingService));

  // Tier 2A: School Master Data & Academic Core
  tenantScoped.route('/academics/timetable', createTimetableRoutes(deps.timetableService));
  tenantScoped.route('/', createSchoolMasterRoutes(deps.schoolMasterService));
  tenantScoped.route('/staff/:staffId/documents', createStaffDocumentsRoutes(deps.staffDocumentsService));

  // Tier 2B: Finance/Fees (Exclusive Admin + Parent Digital Receipts)
  tenantScoped.route('/fees', createFinanceRoutes(deps.financeService));

  // Tier 2B: Staff HR/Payroll, Expenses/Inventory & Live Bus Tracking
  tenantScoped.route('/', createOperationsRoutes(deps.operationsService));

  // Tier 3A & 3B: Class Teacher & Subject Teacher Modules (Fees Strictly Hidden)
  // Adaptive Doubt Chatbot (Phase 4). Mounted before the broader teacher/student routers.
  tenantScoped.route('/teachers/knowledge', createKnowledgeRoutes(deps.knowledgeService));
  tenantScoped.route('/student/ai-doubts', createDoubtChatRoutes(deps.doubtChatService));
  tenantScoped.route('/student/ai-safety', createStudentAiSafetyRoutes(deps.aiSafetyService));
  tenantScoped.route('/parent/ai-safety', createParentAiSafetyRoutes(deps.aiSafetyService));
  tenantScoped.route('/school/ai-safety', createStaffAiSafetyRoutes(deps.aiSafetyService));
  tenantScoped.route('/school/ai', createSchoolAiRoutes(deps.aiUsageService));
  tenantScoped.route('/teachers/ai', createTeacherAiRoutes(deps.aiUsageService));
  tenantScoped.route('/teachers', createTeachersRoutes(deps.teachersService));
  tenantScoped.route('/teachers/homework', createTeacherHomeworkRoutes(deps.homeworkService));
  tenantScoped.route('/teachers', createTeacherPortalFeederRoutes(deps.portalsService));

  // Tier 3C & 3D: Student & Parent PWA Portals
  tenantScoped.route('/student/homework', createStudentHomeworkRoutes(deps.homeworkService));
  tenantScoped.route('/student', createStudentPortalRoutes(deps.portalsService));
  tenantScoped.route('/parent', createParentPortalRoutes(deps.portalsService));
  tenantScoped.route('/parent', createParentFeeRoutes(deps.financeService));
  tenantScoped.route('/parent', createParentBusRoutes(deps.operationsService));

  api.route('/', tenantScoped);

  return api;
}
