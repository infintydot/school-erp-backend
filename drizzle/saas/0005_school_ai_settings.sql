CREATE TABLE "saas_core"."school_ai_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"api_key_encrypted" text,
	"api_key_hint" text,
	"last_check_ok" boolean,
	"last_check_message" text,
	"last_checked_at" timestamp with time zone,
	"updated_by_auth_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_core"."school_ai_settings" ADD CONSTRAINT "school_ai_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE cascade ON UPDATE no action;