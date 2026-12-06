import 'dotenv/config';
import crypto from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { closeDbPools, getSaasDb } from '../db/client.js';
import { authAccounts, authUsers } from '../db/schemas/saas.schema.js';
import { logger } from '../lib/logger.js';

/**
 * Idempotent CLI script to bootstrap the initial platform SUPER_ADMIN account.
 * Usage:
 *   SUPER_ADMIN_EMAIL=owner@schoolerp.com SUPER_ADMIN_PASSWORD=StrongPassword123! npm run seed:super-admin
 */
async function main(): Promise<void> {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  const name = process.env.SUPER_ADMIN_NAME?.trim() || 'Platform Super Admin';

  if (!email || !password || password.length < 8) {
    console.error(
      'ERROR: Provide SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD (min 8 chars) in env.',
    );
    process.exit(1);
  }

  const db = getSaasDb();
  const existing = await db
    .select({ id: authUsers.id, role: authUsers.role })
    .from(authUsers)
    .where(eq(authUsers.email, email))
    .limit(1);

  if (existing[0]) {
    logger.info({ email, role: existing[0].role }, 'Super Admin user already exists — skipping');
    await closeDbPools();
    return;
  }

  const userId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const passwordHash = await hashPassword(password);

  await db.transaction(async (tx) => {
    await tx.insert(authUsers).values({
      id: userId,
      name,
      email,
      emailVerified: true,
      role: 'SUPER_ADMIN',
      secondaryRoles: [],
      tenantId: null,
      isActive: true,
    });

    await tx.insert(authAccounts).values({
      id: accountId,
      accountId: userId,
      providerId: 'credential',
      userId,
      password: passwordHash,
    });
  });

  logger.info({ userId, email }, 'Bootstrapped initial SUPER_ADMIN account successfully');
  await closeDbPools();
}

main().catch(async (err) => {
  logger.error({ err }, 'Failed to seed SUPER_ADMIN');
  await closeDbPools();
  process.exit(1);
});
