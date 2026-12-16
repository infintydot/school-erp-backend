import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { DEPARTMENT_KEYS, getEffectivePermissions, ROLES } from '../auth/roles.js';
import { getSaasDb } from '../db/client.js';
import { tenants } from '../db/schemas/saas.schema.js';
import { classes, staffProfiles, students } from '../db/schemas/tenant.schema.js';
import { withTenantDb } from '../db/tenant/tenant-db.js';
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
  departmentPermissions: z.array(z.string()),
  permissions: z.array(z.string()),
  tenantSlug: z.string().nullable().optional(),
  staffId: z.string().nullable().optional(),
  assignedClassId: z.string().nullable().optional(),
  assignedClassName: z.string().nullable().optional(),
  studentId: z.string().nullable().optional(),
  sessionExpiresAt: z.string(),
});

export function createAuthProfileRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * Returns the authenticated user's minimal profile, roles, department permissions,
   * and workspace links (staffId / assignedClassId / studentId).
   * Zero-Leak DTO: never exposes password hashes, session tokens, internal tenantId, or schema names.
   */
  routes.get('/me', requireAuth(), async (c) => {
    const user = c.get('authUser')!;
    const session = c.get('authSession')!;
    const deptPerms = user.departmentPermissions ?? [];

    let tenantSlug: string | null = null;
    let staffId: string | null = null;
    let assignedClassId: string | null = null;
    let assignedClassName: string | null = null;
    let studentId: string | null = null;

    if (user.tenantId && process.env.NODE_ENV !== 'test') {
      try {
        const saasDb = getSaasDb();
        const [tenantRow] = await saasDb
          .select({ slug: tenants.slug, schemaName: tenants.schemaName })
          .from(tenants)
          .where(eq(tenants.id, user.tenantId))
          .limit(1);

        if (tenantRow) {
          tenantSlug = tenantRow.slug;
          await withTenantDb(tenantRow.schemaName, async (db) => {
            if (user.role === 'STUDENT') {
              const [stu] = await db
                .select({ id: students.id, classId: students.classId })
                .from(students)
                .where(eq(students.authUserId, user.id))
                .limit(1);
              studentId = stu?.id ?? null;
              assignedClassId = stu?.classId ?? null;
              if (stu?.classId) {
                const [stuCls] = await db
                  .select({ gradeName: classes.gradeName, section: classes.section })
                  .from(classes)
                  .where(eq(classes.id, stu.classId))
                  .limit(1);
                if (stuCls) {
                  assignedClassName = `Grade ${stuCls.gradeName}-${stuCls.section}`;
                }
              }
            } else if (user.role !== 'PARENT' && user.role !== 'SUPER_ADMIN') {
              const [staff] = await db
                .select({ id: staffProfiles.id })
                .from(staffProfiles)
                .where(eq(staffProfiles.authUserId, user.id))
                .limit(1);
              if (staff) {
                staffId = staff.id;
                const [cls] = await db
                  .select({
                    id: classes.id,
                    gradeName: classes.gradeName,
                    section: classes.section,
                  })
                  .from(classes)
                  .where(eq(classes.classTeacherStaffId, staff.id))
                  .limit(1);
                assignedClassId = cls?.id ?? null;
                assignedClassName = cls ? `Grade ${cls.gradeName}-${cls.section}` : null;
              }
            }
          });
        }
      } catch {
        // Non-fatal: still return core profile if workspace lookup is unavailable
      }
    }

    const dto = toDto(authProfileDto, {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role,
      effectiveRoles: user.effectiveRoles,
      departmentPermissions: deptPerms,
      permissions: getEffectivePermissions(user.effectiveRoles, deptPerms),
      ...(tenantSlug ? { tenantSlug } : {}),
      ...(staffId ? { staffId } : {}),
      ...(assignedClassId ? { assignedClassId } : {}),
      ...(assignedClassName ? { assignedClassName } : {}),
      ...(studentId ? { studentId } : {}),
      sessionExpiresAt: session.expiresAt.toISOString(),
    });

    return c.json(okResponse(dto), 200);
  });

  return routes;
}
