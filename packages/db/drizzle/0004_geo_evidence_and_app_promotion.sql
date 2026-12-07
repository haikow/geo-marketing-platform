CREATE TYPE "public"."promotion_entry" AS ENUM('post', 'shared_home');--> statement-breakpoint
CREATE TYPE "public"."promotion_event_kind" AS ENUM('entry_visit', 'landing_arrival', 'store_click');--> statement-breakpoint
CREATE TYPE "public"."store_platform" AS ENUM('ios', 'android');--> statement-breakpoint
CREATE TYPE "public"."store_report_status" AS ENUM('verified', 'pending', 'insufficient', 'no_access', 'failed');--> statement-breakpoint
CREATE TABLE "promotion_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "promotion_binding_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"content_id" uuid NOT NULL,
	"entry_type" "promotion_entry" NOT NULL,
	"entry_code" text NOT NULL,
	"config" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_code" text NOT NULL,
	"kind" "promotion_event_kind" NOT NULL,
	"platform" text,
	"action_key" text NOT NULL,
	"session_key" text,
	"counted" boolean DEFAULT true NOT NULL,
	"exclude_reason" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "store_report_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"campaign_code" text NOT NULL,
	"platform" "store_platform" NOT NULL,
	"attribution" text NOT NULL,
	"entry_code" text,
	"window_start" date NOT NULL,
	"window_end" date NOT NULL,
	"window_timezone" text NOT NULL,
	"metrics" jsonb NOT NULL,
	"status" "store_report_status" NOT NULL,
	"source" text NOT NULL,
	"evidence_url" text,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"verified_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "geo_note" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "geo_sample" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "seo_evidence" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "seo_evidence" ADD COLUMN "recheck_reason" text;--> statement-breakpoint
ALTER TABLE "seo_evidence" ADD COLUMN "next_recheck_date" date;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "promotion_binding_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_binding" ADD CONSTRAINT "promotion_binding_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_binding_code_uq" ON "promotion_binding" USING btree ("entry_code") WHERE "promotion_binding"."entry_type" = 'post';--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_binding_active_uq" ON "promotion_binding" USING btree ("content_id") WHERE "promotion_binding"."active" = true;--> statement-breakpoint
CREATE INDEX "promotion_binding_content_idx" ON "promotion_binding" USING btree ("content_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_event_action_uq" ON "promotion_event" USING btree ("entry_code","kind",coalesce("platform", ''),"action_key");--> statement-breakpoint
CREATE INDEX "promotion_event_entry_idx" ON "promotion_event" USING btree ("entry_code","kind","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "store_report_active_uq" ON "store_report" USING btree ("campaign_code","platform","attribution",coalesce("entry_code", ''),"window_start","window_end","window_timezone") WHERE "store_report"."active" = true;--> statement-breakpoint
CREATE INDEX "store_report_entry_idx" ON "store_report" USING btree ("attribution","entry_code");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_note_baseline_uq" ON "geo_note" USING btree ("scope","baseline_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_sample_request_uq" ON "geo_sample" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seo_evidence_request_uq" ON "seo_evidence" USING btree ("request_id");