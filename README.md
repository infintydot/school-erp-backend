# Smart School Management SaaS — Backend API

Multi-tenant School ERP backend built with **Node.js**, **HonoJS**, **Better Auth (HttpOnly Secure Cookies)**, **Drizzle ORM**, and **Neon PostgreSQL (100% Isolated Schema-Per-Tenant)**.

---

## Architecture Highlights

- **Multi-Tenant Schema Isolation**: Control-plane tables live in `saas_core`; every onboarded school automatically gets its own isolated PostgreSQL schema (`tenant_<slug>`) executed via transaction-scoped `SET LOCAL search_path`.
- **Zero-Leak Authentication & Sessions**: Powered by **Better Auth** using `HttpOnly`, `SameSite=Lax`, `Secure` (in production) cookies—never `localStorage` tokens—with cross-tenant session binding (`user.tenantId === resolvedTenant.id`).
- **Strict RBAC & Bias-Free Fee Isolation**:
  - 6 roles: `SUPER_ADMIN`, `SCHOOL_ADMIN`, `CLASS_TEACHER`, `SUBJECT_TEACHER`, `STUDENT`, `PARENT` (with dual-role support for Class Teachers who also teach a subject).
  - Hard `requireFeeAccess` middleware guarantees `CLASS_TEACHER`, `SUBJECT_TEACHER`, and `STUDENT` always receive `403 Forbidden` on every fee/finance route.
- **Zero-Leak DTO Serialization**: Strict Zod output schemas strip internal IDs, schema names, and sensitive fields before responses leave the server.
- **Per-Tenant Feature Toggles**: Super Admin can individually enable/disable `ai_smart_notes`, `ai_question_paper`, `ivr_calls`, `whatsapp_alerts`, `bus_tracking`, `digital_library`, and `gamification` per school.

---

## Tech Stack

- **Runtime**: Node.js 20+ (TypeScript / ESM)
- **HTTP Framework**: HonoJS (`hono`, `@hono/node-server`)
- **Auth**: Better Auth (`better-auth`, `drizzleAdapter`, `openAPI` plugin)
- **Database**: Neon PostgreSQL (`pg`) + Drizzle ORM (`drizzle-orm`, `drizzle-kit`)
- **Validation & Logging**: Zod + Pino (with automatic credential/cookie redaction)
- **API Docs**: Scalar (`@scalar/hono-api-reference`) + OpenAPI 3.1.0
- **Testing**: Vitest

---

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your Neon PostgreSQL URLs and secrets:

```bash
cp .env.example .env
```

Required variables in `.env`:

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | Neon pooled connection string (`sslmode=verify-full`) |
| `DIRECT_DATABASE_URL` | Neon direct (non-pooled) connection string for DDL migrations & schema provisioning |
| `BETTER_AUTH_SECRET` | Random secret (minimum 32 characters) |
| `BETTER_AUTH_URL` | Public base URL of the backend (e.g. `http://localhost:3000`) |
| `PAYMENT_WEBHOOK_SECRET` | HMAC-SHA256 secret for verifying UPI/Card payment gateway webhooks |
| `APP_BASE_DOMAIN` | Base SaaS domain for subdomain tenant resolution (e.g. `schoolerp.local`) |

### 3. Run Database Migrations

Apply `saas_core` control-plane migrations to Neon:

```bash
npm run db:migrate
```

Upgrade all existing per-school tenant schemas (`tenant_<slug>`) to the latest version:

```bash
npm run db:migrate-tenants
```

### 4. Bootstrap Initial Super Admin

PowerShell:

```powershell
$env:SUPER_ADMIN_EMAIL="owner@schoolerp.com"; $env:SUPER_ADMIN_PASSWORD="StrongPassword123!"; npm run seed:super-admin
```

Bash:

```bash
SUPER_ADMIN_EMAIL=owner@schoolerp.com SUPER_ADMIN_PASSWORD=StrongPassword123! npm run seed:super-admin
```

### 5. Start the Development Server

```bash
npm run dev
```

Server starts at `http://localhost:3000`.

---

## Viewing Interactive OpenAPI Docs (Scalar)

When running in `development` mode (`npm run dev`), open these URLs in your browser:

| URL | Description |
| --- | --- |
| **http://localhost:3000/docs** | **Scalar Interactive API Reference** for all School ERP endpoints (`/api/v1/*`, `/health/*`) |
| **http://localhost:3000/openapi.json** | Raw OpenAPI 3.1.0 JSON specification |
| **http://localhost:3000/api/auth/reference** | **Better Auth Scalar Reference** for all authentication endpoints (`/api/auth/*`) |

> **Tip for testing protected routes inside Scalar (`/docs`):**
> 1. Run `POST /api/auth/sign-in/email` right inside Scalar with your Super Admin or School user credentials.
> 2. Your browser automatically stores the `HttpOnly` session cookie.
> 3. For tenant-scoped endpoints, pass the `X-Tenant-Slug` header (e.g. `st-marys-demo`) and click **Send**.
>
> *(Note: `/docs`, `/openapi.json`, and `/api/auth/reference` are automatically disabled when `NODE_ENV=production`.)*

---

## API Module Overview

| Tier | Prefix | Capabilities |
| --- | --- | --- |
| **Health** | `/health/*` | `/live` process probe & `/ready` Neon DB probe |
| **Auth** | `/api/auth/*`, `/api/v1/auth/me` | Better Auth HttpOnly cookie login/logout & Zero-Leak user profile |
| **Tier 1: Super Admin** | `/api/v1/super-admin/*` | School onboarding (+ isolated schema provisioning), subscriptions, auto-suspend, feature toggles, global audit logs |
| **Tier 2A: School Master** | `/api/v1/school/*`, `/academics/*`, `/staff`, `/students`, `/announcements` | Academic years, classes/sections, subjects, timetables, staff & student master, targeted notices |
| **Tier 2B: Finance & Fees** | `/api/v1/fees/*`, `/api/v1/parent/children/:id/fees*` | Admin-only fee structures, ledgers, defaulters, offline/UPI payments, HMAC webhook auto-reconciliation, digital receipts |
| **Tier 2B: Operations** | `/api/v1/hr/*`, `/expenses`, `/inventory`, `/transport/*` | Staff leaves & monthly LOP/PF payroll, school expenses, inventory stock alerts, live bus GPS tracking |
| **Tier 3A & 3B: Teachers** | `/api/v1/teachers/*` | 30-sec bulk attendance, parent broadcasts, 5-star behavior ratings, PTA scheduler, section-wise bulk marks with draft/publish + Smart Bucketing (`<40` / `40–65` / `66–85` / `86+`), doubt queue, syllabus tracker |
| **Tier 3C: Student Portal** | `/api/v1/student/*` | Dashboard, timetable, homework & overdue alerts, progress trends, direct doubts, badges, digital library, AI Smart Notes |
| **Tier 3D: Parent Portal** | `/api/v1/parent/*` | Multi-child overview snapshot (strict ownership check), attendance & behavior, teacher notes, PTA booking, fee pay, live bus tracking |

---

## Available Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start dev server with `tsx watch` |
| `npm run build` | Type-check and compile TypeScript to `dist/` |
| `npm start` | Run compiled production server (`node dist/index.js`) |
| `npm test` | Run full Vitest unit & integration test suite |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm run db:generate` | Generate Drizzle SQL migrations for `saas_core` |
| `npm run db:migrate` | Apply `saas_core` migrations to Neon DB |
| `npm run db:migrate-tenants` | Apply pending versioned migrations to all school tenant schemas |
| `npm run seed:super-admin` | Bootstrap initial platform `SUPER_ADMIN` account |
