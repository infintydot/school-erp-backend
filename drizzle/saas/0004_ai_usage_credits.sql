CREATE TABLE "saas_core"."ai_model_rates" (
	"model" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"credits_per_thousand_input" numeric(10, 3) NOT NULL,
	"credits_per_thousand_output" numeric(10, 3) NOT NULL,
	"price_per_million_input_inr" numeric(12, 4) NOT NULL,
	"price_per_million_output_inr" numeric(12, 4) NOT NULL,
	"updated_by_auth_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saas_core"."ai_usage_daily" (
	"tenant_id" uuid NOT NULL,
	"usage_date" date NOT NULL,
	"feature" text NOT NULL,
	"model" text NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"credits" bigint DEFAULT 0 NOT NULL,
	"cost_inr" numeric(14, 6) DEFAULT '0' NOT NULL,
	CONSTRAINT "ai_usage_daily_tenant_id_usage_date_feature_model_pk" PRIMARY KEY("tenant_id","usage_date","feature","model")
);
--> statement-breakpoint
CREATE TABLE "saas_core"."school_ai_plans" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"credit_allowance" integer NOT NULL,
	"contract_start" date NOT NULL,
	"contract_end" date NOT NULL,
	"price_amount_inr" numeric(12, 2) NOT NULL,
	"tax_percent" numeric(5, 2) DEFAULT '0' NOT NULL,
	"price_includes_tax" boolean DEFAULT true NOT NULL,
	"credits_used" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"updated_by_auth_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_core"."ai_usage_daily" ADD CONSTRAINT "ai_usage_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saas_core"."school_ai_plans" ADD CONSTRAINT "school_ai_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_core"."tenants"("id") ON DELETE cascade ON UPDATE no action;