CREATE TYPE "public"."channel_api_status" AS ENUM('pending', 'admitted', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."asset_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."fact_version_status" AS ENUM('draft', 'effective', 'retired');--> statement-breakpoint
CREATE TYPE "public"."knowledge_kind" AS ENUM('faq', 'contact', 'site', 'promise');--> statement-breakpoint
CREATE TYPE "public"."license_type" AS ENUM('long_term', 'dated');--> statement-breakpoint
CREATE TYPE "public"."product_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."candidate_status" AS ENUM('proposed', 'accepted', 'rejected', 'ignored');--> statement-breakpoint
CREATE TYPE "public"."content_display_status" AS ENUM('draft', 'pending_publish', 'publishing', 'published', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."generation_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."generation_type" AS ENUM('topic', 'draft');--> statement-breakpoint
CREATE TYPE "public"."content_source_type" AS ENUM('manual', 'ai');--> statement-breakpoint
CREATE TYPE "public"."content_version_status" AS ENUM('draft', 'pending_confirmation', 'confirmed', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."geo_mark" AS ENUM('yes', 'no', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."geo_sample_status" AS ENUM('valid', 'not_triggered', 'failed', 'not_executed');--> statement-breakpoint
CREATE TYPE "public"."seo_evidence_kind" AS ENUM('search_console', 'manual_observation', 'page_check');--> statement-breakpoint
CREATE TYPE "public"."publish_plan_status" AS ENUM('draft', 'confirmed', 'superseded', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."publish_mode" AS ENUM('manual', 'api');--> statement-breakpoint
CREATE TYPE "public"."receipt_status" AS ENUM('valid', 'corrected', 'void');--> statement-breakpoint
CREATE TYPE "public"."schedule_type" AS ENUM('now', 'at');--> statement-breakpoint
CREATE TYPE "public"."publish_task_status" AS ENUM('pending', 'pending_manual', 'executing', 'reconciling', 'succeeded', 'failed', 'paused', 'cancelled', 'superseded');--> statement-breakpoint
CREATE TABLE "auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	CONSTRAINT "auth_session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "auth_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"username" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"banned" boolean DEFAULT false NOT NULL,
	"ban_reason" text,
	"ban_expires" timestamp with time zone,
	"posting_eligible" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_user_email_unique" UNIQUE("email"),
	CONSTRAINT "auth_user_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "auth_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "asset_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" uuid NOT NULL,
	"product_id" uuid,
	"kind" text DEFAULT 'image' NOT NULL,
	"owner_id" text,
	"storage_key" text NOT NULL,
	"url" text NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"width" integer,
	"height" integer,
	"license_source" text NOT NULL,
	"license_type" "license_type" NOT NULL,
	"license_valid_until" timestamp with time zone,
	"status" "asset_status" DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "channel_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"market" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en-US' NOT NULL,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"api_status" "channel_api_status" DEFAULT 'pending' NOT NULL,
	"manual_enabled" boolean DEFAULT true NOT NULL,
	"native_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_fact_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"facts" text[] NOT NULL,
	"source_url" text NOT NULL,
	"source_note" text DEFAULT '' NOT NULL,
	"effective_at" timestamp with time zone,
	"status" "fact_version_status" DEFAULT 'draft' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "keyword" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"text" text NOT NULL,
	"intent" text DEFAULT '' NOT NULL,
	"usage" text DEFAULT 'topic' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"kind" "knowledge_kind" NOT NULL,
	"title" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"url" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"model" text NOT NULL,
	"name" text NOT NULL,
	"market" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en-US' NOT NULL,
	"current_fact_version_id" uuid,
	"status" "product_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_asset" (
	"version_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "content_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" text DEFAULT 'AIGUTTA' NOT NULL,
	"brand_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"created_by" text NOT NULL,
	"source_type" "content_source_type" NOT NULL,
	"current_version_id" uuid,
	"topic_candidate_id" uuid,
	"client_request_id" uuid,
	"display_status" "content_display_status" DEFAULT 'draft' NOT NULL,
	"display_hint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" "content_version_status" DEFAULT 'draft' NOT NULL,
	"source_type" "content_source_type" NOT NULL,
	"topic" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"hashtags" text[] DEFAULT '{}' NOT NULL,
	"fact_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"to_verify" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generation_job_id" uuid,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "generation_job_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"type" "generation_type" NOT NULL,
	"status" "generation_status" DEFAULT 'queued' NOT NULL,
	"owner_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"input" jsonb NOT NULL,
	"topic_candidate_id" uuid,
	"content_id" uuid,
	"model" text,
	"prompt_version" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"error" jsonb,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_job_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"provider_request_id" text,
	"model" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"duration_ms" integer,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topic_candidate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "topic_candidate_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"owner_id" text NOT NULL,
	"product_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"reason" text NOT NULL,
	"keywords" text[] DEFAULT '{}' NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_snapshot" jsonb NOT NULL,
	"generation_job_id" uuid NOT NULL,
	"status" "candidate_status" DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"scope" text NOT NULL,
	"baseline_ref" text NOT NULL,
	"note" text NOT NULL,
	"linked_content_id" uuid,
	"linked_post_url" text,
	"execution_evidence" text DEFAULT '' NOT NULL,
	"recheck_note" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "geo_question_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"owner_id" text NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_question_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"question_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"text" text NOT NULL,
	"intent" text DEFAULT '' NOT NULL,
	"is_brand_term" boolean DEFAULT false NOT NULL,
	"market" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en-US' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_sample" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"question_version_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"repeat_no" integer DEFAULT 1 NOT NULL,
	"entry" text NOT NULL,
	"conditions" jsonb NOT NULL,
	"phase" text NOT NULL,
	"group_key" text NOT NULL,
	"planned_at" timestamp with time zone,
	"sampled_at" timestamp with time zone,
	"status" "geo_sample_status" NOT NULL,
	"answer_text" text,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"raw_evidence_url" text,
	"mentioned" "geo_mark" DEFAULT 'unknown' NOT NULL,
	"recommended" "geo_mark" DEFAULT 'unknown' NOT NULL,
	"verified_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"query_id" uuid NOT NULL,
	"kind" "seo_evidence_kind" NOT NULL,
	"source" text NOT NULL,
	"window_start" date,
	"window_end" date,
	"checked_at" timestamp with time zone NOT NULL,
	"metrics" jsonb NOT NULL,
	"screenshot_url" text,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'recorded' NOT NULL,
	"recheck_of_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo_query" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "seo_query_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"owner_id" text NOT NULL,
	"query_text" text NOT NULL,
	"is_brand_term" boolean DEFAULT false NOT NULL,
	"market" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en-US' NOT NULL,
	"site_url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "app_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_id" text,
	"actor_via" text NOT NULL,
	"object_type" text NOT NULL,
	"object_id" text NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"reason" text DEFAULT '' NOT NULL,
	"request_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "confirmation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"object_type" text NOT NULL,
	"object_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	"checklist" jsonb NOT NULL,
	"result" text NOT NULL,
	"operator_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publish_plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"publish_mode" "publish_mode" NOT NULL,
	"schedule_type" "schedule_type" NOT NULL,
	"local_date" text,
	"local_time" text,
	"timezone" text NOT NULL,
	"scheduled_at" timestamp with time zone,
	"status" "publish_plan_status" DEFAULT 'confirmed' NOT NULL,
	"confirmation_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publish_task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "publish_task_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"plan_id" uuid NOT NULL,
	"content_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"publish_mode" "publish_mode" NOT NULL,
	"scheduled_at" timestamp with time zone,
	"status" "publish_task_status" DEFAULT 'pending' NOT NULL,
	"attempt_no" integer DEFAULT 1 NOT NULL,
	"supersedes_task_id" uuid,
	"pause_reason" text,
	"failure_kind" text,
	"failure_reason" text,
	"retryable" boolean DEFAULT false NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "receipt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"post_id" text,
	"post_url" text NOT NULL,
	"dedup_key" text NOT NULL,
	"actual_at" timestamp with time zone NOT NULL,
	"operator_id" text NOT NULL,
	"status" "receipt_status" DEFAULT 'valid' NOT NULL,
	"correction_of_id" uuid,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"task_id" uuid NOT NULL,
	"from_status" "publish_task_status",
	"to_status" "publish_task_status",
	"event" text NOT NULL,
	"actor_id" text,
	"actor_via" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset" ADD CONSTRAINT "asset_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_fact_version" ADD CONSTRAINT "product_fact_version_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keyword" ADD CONSTRAINT "keyword_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge" ADD CONSTRAINT "knowledge_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_asset" ADD CONSTRAINT "content_asset_version_id_content_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."content_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_asset" ADD CONSTRAINT "content_asset_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content" ADD CONSTRAINT "content_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content" ADD CONSTRAINT "content_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content" ADD CONSTRAINT "content_topic_candidate_id_topic_candidate_id_fk" FOREIGN KEY ("topic_candidate_id") REFERENCES "public"."topic_candidate"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_version" ADD CONSTRAINT "content_version_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_job" ADD CONSTRAINT "generation_job_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_generation_job_id_generation_job_id_fk" FOREIGN KEY ("generation_job_id") REFERENCES "public"."generation_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_candidate" ADD CONSTRAINT "topic_candidate_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_candidate" ADD CONSTRAINT "topic_candidate_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_candidate" ADD CONSTRAINT "topic_candidate_generation_job_id_generation_job_id_fk" FOREIGN KEY ("generation_job_id") REFERENCES "public"."generation_job"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_note" ADD CONSTRAINT "geo_note_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_question" ADD CONSTRAINT "geo_question_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_question_version" ADD CONSTRAINT "geo_question_version_question_id_geo_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."geo_question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_sample" ADD CONSTRAINT "geo_sample_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_sample" ADD CONSTRAINT "geo_sample_question_version_id_geo_question_version_id_fk" FOREIGN KEY ("question_version_id") REFERENCES "public"."geo_question_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_evidence" ADD CONSTRAINT "seo_evidence_query_id_seo_query_id_fk" FOREIGN KEY ("query_id") REFERENCES "public"."seo_query"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_query" ADD CONSTRAINT "seo_query_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confirmation" ADD CONSTRAINT "confirmation_version_id_content_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."content_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD CONSTRAINT "publish_plan_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD CONSTRAINT "publish_plan_version_id_content_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."content_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD CONSTRAINT "publish_plan_account_id_channel_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."channel_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD CONSTRAINT "publish_plan_confirmation_id_confirmation_id_fk" FOREIGN KEY ("confirmation_id") REFERENCES "public"."confirmation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_task" ADD CONSTRAINT "publish_task_plan_id_publish_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."publish_plan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_task" ADD CONSTRAINT "publish_task_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_task" ADD CONSTRAINT "publish_task_version_id_content_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."content_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_task" ADD CONSTRAINT "publish_task_account_id_channel_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."channel_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_task_id_publish_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."publish_task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_account_id_channel_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."channel_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_event" ADD CONSTRAINT "task_event_task_id_publish_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."publish_task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_account_user_id_idx" ON "auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_session_user_id_idx" ON "auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_verification_identifier_idx" ON "auth_verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "asset_owner_id_idx" ON "asset" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "asset_product_id_idx" ON "asset" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_fact_version_product_no_uq" ON "product_fact_version" USING btree ("product_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "content_asset_pair_uq" ON "content_asset" USING btree ("version_id","asset_id");--> statement-breakpoint
CREATE INDEX "content_owner_created_idx" ON "content" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "content_owner_request_uq" ON "content" USING btree ("owner_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_version_content_no_uq" ON "content_version" USING btree ("content_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "content_version_one_pending_uq" ON "content_version" USING btree ("content_id") WHERE "content_version"."status" = 'pending_confirmation';--> statement-breakpoint
CREATE UNIQUE INDEX "generation_job_type_request_uq" ON "generation_job" USING btree ("type","request_id");--> statement-breakpoint
CREATE INDEX "generation_job_owner_created_idx" ON "generation_job" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_usage_job_idx" ON "llm_usage" USING btree ("generation_job_id");--> statement-breakpoint
CREATE INDEX "topic_candidate_owner_created_idx" ON "topic_candidate" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_question_version_no_uq" ON "geo_question_version" USING btree ("question_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_sample_slot_uq" ON "geo_sample" USING btree ("question_version_id","batch_id","repeat_no");--> statement-breakpoint
CREATE INDEX "geo_sample_group_idx" ON "geo_sample" USING btree ("group_key","phase");--> statement-breakpoint
CREATE INDEX "seo_evidence_query_idx" ON "seo_evidence" USING btree ("query_id","checked_at");--> statement-breakpoint
CREATE INDEX "seo_query_owner_idx" ON "seo_query" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "api_token_owner_idx" ON "api_token" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "audit_log_object_idx" ON "audit_log" USING btree ("object_type","object_id","id");--> statement-breakpoint
CREATE INDEX "audit_log_actor_idx" ON "audit_log" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "publish_task_version_account_plan_uq" ON "publish_task" USING btree ("version_id","account_id","plan_id");--> statement-breakpoint
CREATE INDEX "publish_task_content_idx" ON "publish_task" USING btree ("content_id");--> statement-breakpoint
CREATE INDEX "publish_task_status_schedule_idx" ON "publish_task" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_account_dedup_uq" ON "receipt" USING btree ("account_id","dedup_key") WHERE "receipt"."status" = 'valid';--> statement-breakpoint
CREATE INDEX "receipt_task_idx" ON "receipt" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_event_task_idx" ON "task_event" USING btree ("task_id","id");