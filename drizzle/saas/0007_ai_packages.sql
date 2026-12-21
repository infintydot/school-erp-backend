CREATE TABLE "saas_core"."ai_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"max_users" integer NOT NULL,
	"credit_allowance" integer NOT NULL,
	"price_amount_inr" numeric(12, 2) NOT NULL,
	"tax_percent" numeric(5, 2) DEFAULT '18' NOT NULL,
	"price_includes_tax" boolean DEFAULT true NOT NULL,
	"updated_by_auth_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_packages_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "saas_core"."school_ai_plans" ADD COLUMN "package_name" text;--> statement-breakpoint
-- A first set to start from, at about 20 questions a year for each user. The platform owner can change or remove them.
INSERT INTO "saas_core"."ai_packages" ("name", "max_users", "credit_allowance", "price_amount_inr") VALUES
	('Starter', 200, 40000, 5000),
	('Small', 500, 100000, 12000),
	('Medium', 1500, 300000, 35000),
	('Large', 3000, 600000, 70000)
ON CONFLICT ("name") DO NOTHING;
