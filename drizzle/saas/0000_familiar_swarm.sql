CREATE SCHEMA "saas_core";
--> statement-breakpoint
CREATE TYPE "saas_core"."billing_cycle" AS ENUM('monthly', 'yearly');--> statement-breakpoint
CREATE TYPE "saas_core"."plan_tier" AS ENUM('basic', 'standard', 'premium');--> statement-breakpoint
CREATE TYPE "saas_core"."subscription_status" AS ENUM('trialing', 'active', 'past_due', 'cancelled');--> statement-breakpoint
CREATE TYPE "saas_core"."tenant_status" AS ENUM('provisioning', 'active', 'suspended', 'archived');--> statement-breakpoint
CREATE TABLE "saas_core"."global_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"actor_id" text,
	"actor_role" text,
	"action" text NOT NULL,
	"resource" text NOT NULL,
	"status_code" integer NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"request_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saas_core"."subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_tier" "saas_core"."plan_tier" DEFAULT 'basic' NOT NULL,
	"billing_cycle" "saas_core"."billing_cycle" DEFAULT 'monthly' NOT NULL,
	"status" "saas_core"."subscription_status" DEFAULT 'trialing' NOT NULL,
	"amount_minor_units" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"current_period_start" timestamp with time zone NOT NULL,
	"current_period_end" timestamp with time zone NOT NULL,
	"auto_suspend_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saas_core"."tenant_feature_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saas_core"."tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"schema_name" text NOT NULL,
	"name" text NOT NULL,
	"logo_url" text,
	"custom_domain" text,
	"status" "saas_core"."tenant_status" DEFAULT 'provisioning' NOT NULL,
	"plan_tier" "saas_core"."plan_tier" DEFAULT 'basic' NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"locale" text DEFAULT 'en-IN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_core"."global_audit_logs" ADD CONSTRAINT "global_audit_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saas_core"."subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saas_core"."tenant_feature_flags" ADD CONSTRAINT "tenant_feature_flags_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "global_audit_logs_created_at_idx" ON "saas_core"."global_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "global_audit_logs_tenant_created_idx" ON "saas_core"."global_audit_logs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "global_audit_logs_action_idx" ON "saas_core"."global_audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "subscriptions_tenant_id_idx" ON "saas_core"."subscriptions" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "subscriptions_status_period_end_idx" ON "saas_core"."subscriptions" USING btree ("status","current_period_end");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_feature_flags_tenant_key_uidx" ON "saas_core"."tenant_feature_flags" USING btree ("tenant_id","feature_key");--> statement-breakpoint
CREATE INDEX "tenant_feature_flags_tenant_id_idx" ON "saas_core"."tenant_feature_flags" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_slug_uidx" ON "saas_core"."tenants" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_schema_name_uidx" ON "saas_core"."tenants" USING btree ("schema_name");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_custom_domain_uidx" ON "saas_core"."tenants" USING btree ("custom_domain");--> statement-breakpoint
CREATE INDEX "tenants_status_idx" ON "saas_core"."tenants" USING btree ("status");