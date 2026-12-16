ALTER TYPE "saas_core"."user_role" ADD VALUE 'SUB_ADMIN' BEFORE 'CLASS_TEACHER';--> statement-breakpoint
ALTER TYPE "saas_core"."user_role" ADD VALUE 'HR' BEFORE 'CLASS_TEACHER';--> statement-breakpoint
ALTER TYPE "saas_core"."user_role" ADD VALUE 'ACADEMIC_COORDINATOR' BEFORE 'CLASS_TEACHER';--> statement-breakpoint
ALTER TYPE "saas_core"."user_role" ADD VALUE 'EXAM_COORDINATOR' BEFORE 'CLASS_TEACHER';--> statement-breakpoint
ALTER TYPE "saas_core"."user_role" ADD VALUE 'ACCOUNTS_STAFF' BEFORE 'CLASS_TEACHER';--> statement-breakpoint
ALTER TYPE "saas_core"."user_role" ADD VALUE 'VAN_DRIVER';--> statement-breakpoint
ALTER TABLE "saas_core"."auth_users" ADD COLUMN "department_permissions" text[] DEFAULT '{}' NOT NULL;