/**
 * OpenAPI 3.1.0 specification for Smart School Management SaaS Backend (Phases 1–7).
 * Served at GET /openapi.json and rendered interactively by Scalar at GET /docs.
 */
export function buildOpenApiSpec(serverUrl: string): Record<string, unknown> {
  const tenantHeaderParam = {
    name: 'X-Tenant-Slug',
    in: 'header',
    required: true,
    description: 'School tenant slug (e.g. st-marys-demo). Alternatively resolved from subdomain or custom domain.',
    schema: { type: 'string', example: 'st-marys-demo' },
  };

  const jsonBody = (example: Record<string, unknown>) => ({
    required: true,
    content: {
      'application/json': {
        schema: { type: 'object' },
        example,
      },
    },
  });

  const okResp = (description = 'Success') => ({
    '200': { description },
    '401': { description: 'Unauthorized' },
    '403': { description: 'Forbidden (RBAC / Cross-Tenant / Fee Isolation / Feature Disabled)' },
  });

  const createdResp = (description = 'Created') => ({
    '201': { description },
    '400': { description: 'Validation Error' },
    '401': { description: 'Unauthorized' },
    '403': { description: 'Forbidden' },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'Schoster Backend API',
      version: '1.0.0',
      description:
        'Multi-tenant Schoster backend built with HonoJS, Better Auth (HttpOnly Secure Cookies), Drizzle ORM, and Neon PostgreSQL (schema-per-tenant isolation). Sign in first via POST /api/auth/sign-in/email (or see /api/auth/reference) so your browser stores the HttpOnly session cookie automatically.',
    },
    servers: [{ url: serverUrl, description: 'Current Server' }],
    tags: [
      { name: 'Health', description: 'Liveness & Neon PostgreSQL readiness probes' },
      { name: 'Auth', description: 'Better Auth HttpOnly cookie sessions & user profile' },
      { name: 'Tier 1: Super Admin', description: 'Master SaaS control panel — school onboarding, subscriptions, feature toggles & global audit logs' },
      { name: 'Tier 2A: School Master', description: 'Academic years, classes, subjects, timetables, staff, students & announcements' },
      { name: 'Tier 2B: Finance & Fees', description: 'Exclusive Admin fee management, Parent UPI checkout & HMAC webhook reconciliation (Strictly hidden from teachers)' },
      { name: 'Tier 2B: Operations', description: 'Staff HR/Payroll, Expenses, Inventory & Live Bus GPS Tracking' },
      { name: 'Tier 3A: Class Teacher', description: 'Bulk daily attendance, structured parent broadcasts, 5-star behavior ratings & PTA management' },
      { name: 'Tier 3B: Subject Teacher', description: 'Exams, Excel-style bulk marks, Smart Student Bucketing (<40 / 40-65 / 66-85 / 86+), doubts & syllabus tracker' },
      { name: 'Tier 3C: Student Portal', description: 'PWA student dashboard, homework, progress, doubts, badges, digital library & AI Smart Notes' },
      { name: 'Tier 3D: Parent Portal', description: 'PWA parent 3-second child snapshot, attendance/behavior, fees, PTA booking & live bus tracking' },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'schoolerp.session_token',
          description: 'HttpOnly session cookie issued by POST /api/auth/sign-in/email',
        },
      },
    },
    security: [{ cookieAuth: [] }],
    paths: {
      // --- Health ---
      '/health/live': {
        get: { tags: ['Health'], summary: 'Process liveness probe', security: [], responses: { '200': { description: 'Alive' } } },
      },
      '/health/ready': {
        get: { tags: ['Health'], summary: 'Neon PostgreSQL readiness probe', security: [], responses: { '200': { description: 'Ready' }, '503': { description: 'DB unavailable' } } },
      },

      // --- Auth ---
      '/api/auth/sign-in/email': {
        post: {
          tags: ['Auth'],
          summary: 'Sign in with email & password (sets HttpOnly cookie)',
          security: [],
          requestBody: jsonBody({ email: 'owner@schoolerp.com', password: 'StrongPassword123!' }),
          responses: { '200': { description: 'Signed in (HttpOnly cookies set)' }, '401': { description: 'Invalid credentials' } },
        },
      },
      '/api/auth/sign-out': {
        post: { tags: ['Auth'], summary: 'Sign out and clear HttpOnly session cookie', responses: { '200': { description: 'Signed out' } } },
      },
      '/api/v1/auth/me': {
        get: { tags: ['Auth'], summary: 'Get authenticated user profile, effective roles & permissions (Zero-Leak DTO)', responses: okResp() },
      },
      '/api/v1/tenant/info': {
        get: {
          tags: ['Auth'],
          summary: 'Get public school branding & feature flags',
          security: [],
          parameters: [tenantHeaderParam],
          responses: { '200': { description: 'Public school branding DTO' }, '404': { description: 'Tenant not found' } },
        },
      },

      // --- Tier 1: Super Admin ---
      '/api/v1/super-admin/ai/settings': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'Platform AI settings (Gemini). Never returns the API key, only a hint.', responses: okResp() },
        put: { tags: ['Tier 1: Super Admin'], summary: 'Update AI settings: enable flag, models, embedding size, or the write-only API key', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: okResp() },
      },
      '/api/v1/super-admin/ai/models': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'List Gemini chat and embedding models (live when a key is saved, otherwise a fallback list)', responses: okResp() },
      },
      '/api/v1/super-admin/ai/test': {
        post: { tags: ['Tier 1: Super Admin'], summary: 'Check the saved Gemini key with one chat call and one embedding call', responses: okResp() },
      },
      '/api/v1/super-admin/overview': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'Master SaaS platform overview metrics', responses: okResp() },
      },
      '/api/v1/super-admin/tenants': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'List onboarded schools (paginated)', responses: okResp() },
        post: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Onboard new school (auto-creates isolated Postgres schema + School Admin)',
          requestBody: jsonBody({
            name: 'Sunrise Academy',
            slug: 'sunrise-academy',
            planTier: 'premium',
            billingCycle: 'yearly',
            amountMinorUnits: 1200000,
            adminName: 'Principal Rao',
            adminEmail: 'principal@sunrise.edu.in',
          }),
          responses: createdResp('School onboarded & isolated DB schema provisioned'),
        },
      },
      '/api/v1/super-admin/tenants/{tenantId}': {
        get: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Get school tenant details, subscription & feature flags',
          parameters: [{ name: 'tenantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: okResp(),
        },
      },
      '/api/v1/super-admin/tenants/{tenantId}/status': {
        patch: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Suspend, reactivate, or archive a school tenant',
          parameters: [{ name: 'tenantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonBody({ status: 'suspended', reason: 'SaaS subscription overdue' }),
          responses: okResp(),
        },
      },
      '/api/v1/super-admin/tenants/{tenantId}/subscription': {
        put: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Create or update a school SaaS subscription',
          parameters: [{ name: 'tenantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonBody({
            planTier: 'premium',
            billingCycle: 'yearly',
            status: 'active',
            amountMinorUnits: 1200000,
            currency: 'INR',
            currentPeriodStart: '2026-06-01T00:00:00.000Z',
            currentPeriodEnd: '2027-06-01T00:00:00.000Z',
          }),
          responses: okResp(),
        },
      },
      '/api/v1/super-admin/tenants/{tenantId}/features': {
        get: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Get feature toggles for a school',
          parameters: [{ name: 'tenantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: okResp(),
        },
        put: {
          tags: ['Tier 1: Super Admin'],
          summary: 'Toggle SaaS modules per school (AI Smart Notes, IVR, WhatsApp, Bus Tracking)',
          parameters: [{ name: 'tenantId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonBody({ features: { ai_smart_notes: true, bus_tracking: false, ivr_calls: true } }),
          responses: okResp(),
        },
      },
      '/api/v1/super-admin/subscriptions/due': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'List upcoming renewal & past-due subscriptions', responses: okResp() },
      },
      '/api/v1/super-admin/subscriptions/enforce-overdue': {
        post: { tags: ['Tier 1: Super Admin'], summary: 'Auto-suspend overdue tenants', responses: okResp() },
      },
      '/api/v1/super-admin/audit-logs': {
        get: { tags: ['Tier 1: Super Admin'], summary: 'Global cross-tenant security & admin audit logs', responses: okResp() },
      },

      // --- Tier 2A: School Master & Academics ---
      '/api/v1/school/dashboard': {
        get: { tags: ['Tier 2A: School Master'], summary: 'Master school dashboard summary (Admin only)', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/school/registers': {
        get: { tags: ['Tier 2A: School Master'], summary: 'Attendance today for every class, with who takes it', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/academics/years': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List academic years', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Create academic year',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ name: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', isCurrent: true }),
          responses: createdResp(),
        },
      },
      '/api/v1/academics/classes': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List classes & sections', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Create class & section (LKG–12th)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ academicYearId: 'uuid', gradeName: '10', section: 'A', capacity: 40 }),
          responses: createdResp(),
        },
      },
      '/api/v1/academics/subjects': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List subjects', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Create subject',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ code: 'MATH-10', name: 'Mathematics', department: 'STEM' }),
          responses: createdResp(),
        },
      },
      '/api/v1/staff': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List staff directory', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Add staff & provision Better Auth login credentials',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({
            employeeCode: 'EMP-101',
            fullName: 'Meena Krishnan',
            email: 'meena@stmarysdemo.edu.in',
            designation: 'Class Teacher',
            primaryRole: 'CLASS_TEACHER',
            secondaryRoles: ['SUBJECT_TEACHER'],
          }),
          responses: createdResp(),
        },
      },
      '/api/v1/staff/{staffId}/documents': {
        get: {
          tags: ['Tier 2A: School Master'],
          summary: 'List staff KYC/HR documents stored in Neon Object Storage',
          parameters: [
            tenantHeaderParam,
            { name: 'staffId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Upload staff document (Aadhaar, PAN, certificate) to Neon Object Storage',
          parameters: [
            tenantHeaderParam,
            { name: 'staffId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: createdResp(),
        },
      },
      '/api/v1/staff/{staffId}/documents/{documentId}/url': {
        get: {
          tags: ['Tier 2A: School Master'],
          summary: 'Get short-lived presigned Neon Object Storage URL for staff document',
          parameters: [
            tenantHeaderParam,
            { name: 'staffId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/students': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List students (Zero-Leak DTO, zero fee fields)', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Admit student (+ optional student & parent login creation)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({
            admissionNumber: 'ADM-2026-001',
            rollNumber: '10A-01',
            fullName: 'Arjun Kumar',
            bloodGroup: 'O+',
            parentName: 'Ramesh Kumar',
            parentPhone: '+919876543210',
            parentEmail: 'ramesh@example.com',
            createParentLogin: true,
          }),
          responses: createdResp(),
        },
      },
      '/api/v1/announcements': {
        get: { tags: ['Tier 2A: School Master'], summary: 'List targeted school announcements', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2A: School Master'],
          summary: 'Publish targeted announcement (all / teachers / students / parents)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ title: 'Quarterly Exam Schedule', body: 'Exams start Monday.', category: 'exam', targetAudience: 'all' }),
          responses: createdResp(),
        },
      },

      // --- Tier 2B: Finance & Fees ---
      '/api/v1/fees/overview': {
        get: { tags: ['Tier 2B: Finance & Fees'], summary: 'Revenue vs pending dues overview (Admin only — 403 for teachers)', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/fees/structures': {
        get: { tags: ['Tier 2B: Finance & Fees'], summary: 'List fee structures', parameters: [tenantHeaderParam], responses: okResp() },
        post: {
          tags: ['Tier 2B: Finance & Fees'],
          summary: 'Create fee structure (Admission, Term, Uniform, Book, Previous Due)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ academicYearId: 'uuid', category: 'term', name: 'Term 1 Fee', amountMinorUnits: 1500000, dueDate: '2026-08-10' }),
          responses: createdResp(),
        },
      },
      '/api/v1/fees/ledgers/assign': {
        post: {
          tags: ['Tier 2B: Finance & Fees'],
          summary: 'Bulk-assign fee structure to class or individual student',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ feeStructureId: 'uuid', classId: 'uuid' }),
          responses: createdResp(),
        },
      },
      '/api/v1/fees/defaulters': {
        get: { tags: ['Tier 2B: Finance & Fees'], summary: 'List overdue fee defaulters for follow-up', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/fees/payments/offline': {
        post: {
          tags: ['Tier 2B: Finance & Fees'],
          summary: 'Record offline cash/cheque payment & generate digital receipt',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ ledgerId: 'uuid', amountMinorUnits: 1500000, paymentMethod: 'cash' }),
          responses: createdResp(),
        },
      },
      '/api/v1/fees/webhooks/payment': {
        post: {
          tags: ['Tier 2B: Finance & Fees'],
          summary: 'UPI/Card payment gateway webhook (HMAC-SHA256 verified auto-reconciliation)',
          security: [],
          parameters: [
            tenantHeaderParam,
            { name: 'X-Payment-Signature', in: 'header', required: true, schema: { type: 'string' } },
          ],
          requestBody: jsonBody({ gatewayOrderId: 'ord_123', gatewayPaymentId: 'pay_456', amountMinorUnits: 1500000, status: 'captured' }),
          responses: okResp(),
        },
      },
      '/api/v1/fees/receipts/{receiptNumber}': {
        get: {
          tags: ['Tier 2B: Finance & Fees'],
          summary: 'Get digital receipt (Admin or owning Parent only)',
          parameters: [
            tenantHeaderParam,
            { name: 'receiptNumber', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: okResp(),
        },
      },

      // --- Tier 2B: Operations ---
      '/api/v1/hr/leaves': {
        get: { tags: ['Tier 2B: Operations'], summary: 'List staff leave requests', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 2B: Operations'], summary: 'Apply for staff leave', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/hr/payroll/generate': {
        post: {
          tags: ['Tier 2B: Operations'],
          summary: 'Generate monthly payroll & payslip (auto LOP + PF deductions, plus ESI + tax from the saved salary structure; otherDeductionsMinorUnits, if sent, must be the full total including ESI + tax)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ staffId: 'uuid', payMonth: '2026-07', grossMinorUnits: 5000000, lopDays: 1, pfPercentage: 12 }),
          responses: createdResp(),
        },
      },
      '/api/v1/expenses': {
        get: { tags: ['Tier 2B: Operations'], summary: 'List school maintenance expenses', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 2B: Operations'], summary: 'Record school expense (EB, bus fuel, repairs)', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/inventory': {
        get: { tags: ['Tier 2B: Operations'], summary: 'List uniform/book/asset inventory with low-stock alerts', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 2B: Operations'], summary: 'Create inventory SKU', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/transport/routes': {
        get: { tags: ['Tier 2B: Operations'], summary: 'List bus routes (requires bus_tracking flag)', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 2B: Operations'], summary: 'Create bus route & stops', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/transport/routes/{routeId}/gps': {
        post: {
          tags: ['Tier 2B: Operations'],
          summary: 'Ingest live GPS coordinates for a school bus',
          parameters: [
            tenantHeaderParam,
            { name: 'routeId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonBody({ latitude: 13.0067, longitude: 80.2573, speedKmh: 32, heading: 90 }),
          responses: createdResp(),
        },
      },

      // --- Tier 3A & 3B: Teachers ---
      '/api/v1/teachers/attendance/bulk': {
        post: {
          tags: ['Tier 3A: Class Teacher'],
          summary: '30-second bulk daily attendance marking',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ classId: 'uuid', attendanceDate: '2026-07-15', entries: [{ studentId: 'uuid', status: 'present' }] }),
          responses: okResp(),
        },
      },
      '/api/v1/teachers/broadcasts': {
        post: { tags: ['Tier 3A: Class Teacher'], summary: 'Send structured parent broadcast note', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/teachers/behavior': {
        post: { tags: ['Tier 3A: Class Teacher'], summary: 'Submit 5-star behavior / sports / extracurricular rating', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/teachers/pta': {
        get: { tags: ['Tier 3A: Class Teacher'], summary: 'List PTA appointment requests', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/exams': {
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Create exam (Daily / Monthly / Quarterly / Half-Yearly)', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/teachers/exams/{examId}/sections': {
        put: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Set the question pattern of an exam (must add up to its max marks)',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonBody({
            sections: [{ label: '1-Mark', marksPerQuestion: 1, questionCount: 10 }],
            clearMarks: false,
          }),
          responses: okResp(),
        },
      },
      '/api/v1/teachers/analytics/class': {
        get: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Class results for one subject: bands, averages and section strengths per exam',
          parameters: [
            tenantHeaderParam,
            { name: 'classId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'subjectId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/teachers/students/{studentId}/progress': {
        get: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'One student\'s marks in a class you teach, drafts included',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/teachers/exams/{examId}/marks': {
        get: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Marks entry sheet: sections, class list and saved marks',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/teachers/exams/{examId}/marks/publish': {
        post: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Publish marks to students and parents',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonBody({ allowMissing: false }),
          responses: okResp(),
        },
        delete: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Take published marks back to draft',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/teachers/exams/{examId}/marks/bulk': {
        put: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Excel-style bulk marks entry + automatic Smart Bucketing (<40 / 40-65 / 66-85 / 86+)',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonBody({
            entries: [
              { studentId: 'uuid', sectionMarks: [{ sectionId: 'uuid', marksObtained: 8 }] },
              { studentId: 'uuid', isAbsent: true },
            ],
            clearStudentIds: [],
          }),
          responses: okResp(),
        },
      },
      '/api/v1/teachers/exams/{examId}/bucketing': {
        get: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Get Weak / Average / Good / High student buckets & exam statistics',
          parameters: [
            tenantHeaderParam,
            { name: 'examId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/teachers/knowledge/documents': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'List knowledge documents for a subject (teacher notes, Q&A, marking scheme)', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Create a draft knowledge document from pasted text', parameters: [tenantHeaderParam], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: createdResp() },
      },
      '/api/v1/teachers/knowledge/documents/pdf': {
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Create a draft knowledge document from a PDF (multipart, text read by Gemini, max 10 MB)', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/teachers/knowledge/documents/{documentId}/publish': {
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Publish a draft: split into chunks, embed with Gemini, make available to the chatbot', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/knowledge/documents/{documentId}/archive': {
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Archive a document and remove its indexed chunks', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/knowledge/insights': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'Doubt counts by chapter for the last 7 days, with alerts when 3+ students ask about a chapter with no notes', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/doubts': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'List student doubt ticketing queue', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/syllabus': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'Get syllabus completion progress', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 3B: Subject Teacher'], summary: 'Add syllabus chapter/topic', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/teachers/homework': {
        get: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'List homework with submission counts (teachers see only classes and subjects they teach)',
          parameters: [
            tenantHeaderParam,
            { name: 'classId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'subjectId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 20, maximum: 50 } },
          ],
          responses: okResp(),
        },
        post: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Give homework to a class (maxMarks null = feedback only)',
          parameters: [tenantHeaderParam],
          requestBody: jsonBody({ classId: 'uuid', subjectId: 'uuid', title: 'Exercise 4.2', description: 'Solve Q1 to Q10', dueDate: '2027-01-15', maxMarks: 10 }),
          responses: createdResp(),
        },
      },
      '/api/v1/teachers/homework/targets': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'Class and subject pairs I can give homework to', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/teachers/homework/{homeworkId}': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'Homework with every student: submitted, late, returned, reviewed or missing', parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
        delete: { tags: ['Tier 3B: Subject Teacher'], summary: 'Delete homework with all submissions and files', parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
      },
      '/api/v1/teachers/homework/{homeworkId}/submissions/{submissionId}': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'One submission with files and earlier attempts', parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'submissionId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
      },
      '/api/v1/teachers/homework/{homeworkId}/submissions/{submissionId}/review': {
        put: {
          tags: ['Tier 3B: Subject Teacher'],
          summary: 'Review with marks and feedback, or return for correction',
          description: "decision is 'reviewed' or 'returned' (feedback required). Returns 409 if the student has sent a newer attempt.",
          parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'submissionId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonBody({ decision: 'reviewed', attemptNumber: 1, marksObtained: 8.5, feedback: 'Good steps. Check Q7.' }),
          responses: okResp(),
        },
      },
      '/api/v1/teachers/homework/files/{fileId}/url': {
        get: { tags: ['Tier 3B: Subject Teacher'], summary: 'Temporary link (5 minutes) to a submitted file', parameters: [tenantHeaderParam, { name: 'fileId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
      },

      // --- Tier 3C: Student Portal ---
      '/api/v1/student/ai-doubts/history': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Adaptive doubt chat history for one subject (last 60 messages)', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/ai-doubts/messages': {
        post: { tags: ['Tier 3C: Student Portal'], summary: 'Ask a doubt. Off-topic messages get a polite refusal without a model call.', parameters: [tenantHeaderParam], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: createdResp() },
      },
      '/api/v1/student/ai-doubts/messages/{messageId}/escalate': {
        post: { tags: ['Tier 3C: Student Portal'], summary: 'Send an answered doubt to the subject teacher queue (idempotent)', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/dashboard': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Student profile, teacher directory & timetable', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/homework': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Homework feed with status, marks and teacher feedback', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/homework/{homeworkId}/submission': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'My submission with files and earlier attempts (null if not submitted)', parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
      },
      '/api/v1/student/homework/{homeworkId}/submit': {
        post: {
          tags: ['Tier 3C: Student Portal'],
          summary: 'Submit or resubmit homework',
          description:
            'Up to 5 PDF/PNG/JPG/WEBP files of 10 MB each. Each submit is saved as a new attempt and earlier attempts are kept. Returns 409 once the teacher has reviewed the work, or if baseAttemptNumber is out of date.',
          parameters: [tenantHeaderParam, { name: 'homeworkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    submissionText: { type: 'string', maxLength: 4000 },
                    files: { type: 'array', maxItems: 5, items: { type: 'string', format: 'binary' } },
                    keepFileIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
                    baseAttemptNumber: { type: 'integer', minimum: 0 },
                  },
                },
              },
              'application/json': { example: { submissionText: 'x = 3 or x = -2' } },
            },
          },
          responses: okResp(),
        },
      },
      '/api/v1/student/homework/files/{fileId}/url': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Temporary link (5 minutes) to one of my homework files', parameters: [tenantHeaderParam, { name: 'fileId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: okResp() },
      },
      '/api/v1/student/progress': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Exam marks & subject-wise performance trends', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/goals': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Subject goals with gap, milestone, recovery plan and guidance (published marks only)', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/goals/{subjectId}': {
        put: {
          tags: ['Tier 3C: Student Portal'],
          summary: 'Set or change a subject target (0-100 % of total marks); subject must be taken by the class',
          parameters: [
            tenantHeaderParam,
            { name: 'subjectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
        delete: {
          tags: ['Tier 3C: Student Portal'],
          summary: 'Remove a subject target (guidance is kept)',
          parameters: [
            tenantHeaderParam,
            { name: 'subjectId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/student/doubts': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'View submitted & resolved doubts', parameters: [tenantHeaderParam], responses: okResp() },
        post: { tags: ['Tier 3C: Student Portal'], summary: 'Post direct subject doubt (auto-routed to Subject Teacher)', parameters: [tenantHeaderParam], responses: createdResp() },
      },
      '/api/v1/student/badges': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Gamification badges', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/library': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'Digital library catalog & borrowed books', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/student/ai-notes': {
        get: { tags: ['Tier 3C: Student Portal'], summary: 'AI Smart Notes (Weak <40 short notes & flowcharts / High 90+ HOTS)', parameters: [tenantHeaderParam], responses: okResp() },
      },

      // --- Tier 3D: Parent Portal ---
      '/api/v1/parent/children': {
        get: { tags: ['Tier 3D: Parent Portal'], summary: 'List linked children', parameters: [tenantHeaderParam], responses: okResp() },
      },
      '/api/v1/parent/children/{studentId}/overview': {
        get: {
          tags: ['Tier 3D: Parent Portal'],
          summary: '3-second child overview snapshot (strict ownership check)',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/progress': {
        get: {
          tags: ['Tier 3D: Parent Portal'],
          summary: 'Published marks for charts: subject trends and section strengths',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/goals': {
        get: {
          tags: ['Tier 3D: Parent Portal'],
          summary: "Child's subject goals and recent averages (strict ownership check)",
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/fees': {
        get: {
          tags: ['Tier 3D: Parent Portal'],
          summary: 'Child fee tracker, paid history & remaining dues',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/fees/checkout': {
        post: {
          tags: ['Tier 3D: Parent Portal'],
          summary: 'Initiate UPI / Card online fee payment',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonBody({ ledgerId: 'uuid', amountMinorUnits: 1500000, paymentMethod: 'upi' }),
          responses: createdResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/pta': {
        post: {
          tags: ['Tier 3D: Parent Portal'],
          summary: 'Book 1-on-1 PTA slot with Class Teacher',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: createdResp(),
        },
      },
      '/api/v1/parent/children/{studentId}/bus-live': {
        get: {
          tags: ['Tier 3D: Parent Portal'],
          summary: 'Live school bus GPS location & driver emergency contact',
          parameters: [
            tenantHeaderParam,
            { name: 'studentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: okResp(),
        },
      },
    },
  };
}
