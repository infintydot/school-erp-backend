import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  APP_BASE_DOMAIN: z.string().min(1).default('schoolerp.local'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://127.0.0.1:5174,http://localhost:3000')
    .transform((val) =>
      val
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),

  // Neon PostgreSQL
  DATABASE_URL: z
    .string()
    .url('DATABASE_URL must be a valid PostgreSQL connection URL')
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'DATABASE_URL must use postgres:// or postgresql:// scheme',
    ),
  DIRECT_DATABASE_URL: z
    .string()
    .url('DIRECT_DATABASE_URL must be a valid PostgreSQL connection URL')
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'DIRECT_DATABASE_URL must use postgres:// or postgresql:// scheme',
    )
    .optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(30),
  /** Stay open all the time. Opening one takes seconds, so a busy moment must not have to wait for it. */
  DB_POOL_MIN: z.coerce.number().int().min(0).max(100).default(15),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(300_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),

  // Better Auth
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters long'),
  BETTER_AUTH_URL: z
    .string()
    .url('BETTER_AUTH_URL must be a valid URL')
    .default('http://localhost:3000'),

  // Adaptive Doubt Chatbot: AES-256-GCM key (32 random bytes, base64) that encrypts the Gemini API key
  AI_SETTINGS_ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),

  // Payment Gateway Webhook Verification (Razorpay / Cashfree / UPI)
  PAYMENT_WEBHOOK_SECRET: z
    .string()
    .min(16)
    .default('dev-payment-webhook-secret-change-me'),

  // Neon Object Storage (S3-compatible, injected by `neon env pull` / `neon deploy`)
  AWS_ACCESS_KEY_ID: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  AWS_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  AWS_ENDPOINT_URL_S3: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => !v || z.string().url().safeParse(v).success,
      'AWS_ENDPOINT_URL_S3 must be a valid URL',
    ),
  AWS_REGION: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : 'us-east-1')),
  NEON_STORAGE_BUCKET: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : 'erp-documents')),

  // Rate limiting & Logging
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(120),
  AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(15),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return parsed.data;
}

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = loadEnv();
  }
  return cachedEnv;
}
