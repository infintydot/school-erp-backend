CREATE TABLE "saas_core"."ai_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"provider" text DEFAULT 'gemini' NOT NULL,
	"chat_model" text DEFAULT 'gemini-2.5-flash' NOT NULL,
	"embedding_model" text DEFAULT 'gemini-embedding-001' NOT NULL,
	"embedding_dimensions" integer DEFAULT 768 NOT NULL,
	"api_key_encrypted" text,
	"api_key_hint" text,
	"updated_by_auth_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
