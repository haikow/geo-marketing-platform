ALTER TYPE "public"."promotion_event_kind" ADD VALUE 'smart_visit';--> statement-breakpoint
CREATE TABLE "promotion_channel_target" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"master_link_id" uuid NOT NULL,
	"source_code" text NOT NULL,
	"ios_url" text,
	"android_url" text,
	"ios_campaign_token" text,
	"android_utm_source" text,
	"android_utm_campaign" text,
	"verified" boolean DEFAULT false NOT NULL,
	"request_id" uuid,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_external_metric" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "promotion_external_metric_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_key" text NOT NULL,
	"canonical_key" text NOT NULL,
	"window_start" date NOT NULL,
	"window_end" date NOT NULL,
	"window_timezone" text NOT NULL,
	"status" "store_report_status" DEFAULT 'verified' NOT NULL,
	"currency" text,
	"metrics" jsonb NOT NULL,
	"tracking_id" text,
	"ad_id" text,
	"paid_type" text DEFAULT 'unknown' NOT NULL,
	"evidence_url" text,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"verified_by" text NOT NULL,
	"request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_master_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"serial" integer GENERATED ALWAYS AS IDENTITY (sequence name "promotion_master_link_serial_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"promotion_code" text NOT NULL,
	"tracking_id" text NOT NULL,
	"slug" text NOT NULL,
	"project_id" text DEFAULT 'AIGUTTA' NOT NULL,
	"app_id" text DEFAULT 'GUTTA_APP' NOT NULL,
	"activity_id" text NOT NULL,
	"scope_key" text NOT NULL,
	"content_id" uuid,
	"video_id" text,
	"entry_type" "promotion_entry" DEFAULT 'post' NOT NULL,
	"active_version_no" integer DEFAULT 1 NOT NULL,
	"shlink_short_code" text,
	"shlink_domain" text,
	"shlink_short_url" text,
	"shlink_synced_at" timestamp with time zone,
	"shlink_sync_error" text,
	"verification_status" text DEFAULT 'pending_test' NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" text,
	"verification_note" text DEFAULT '' NOT NULL,
	"tested_devices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"request_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_master_link_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"master_link_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"ios_store_url" text,
	"android_store_url" text,
	"ios_fallback_mode" text DEFAULT 'campaign' NOT NULL,
	"ios_attribution_scope" text DEFAULT 'content' NOT NULL,
	"android_attribution_scope" text DEFAULT 'content' NOT NULL,
	"config_snapshot" jsonb NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"effective_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_platform" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"source_code" text NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"request_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_sync_state" (
	"connector_key" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"mode" text DEFAULT 'auto' NOT NULL,
	"status" text DEFAULT 'not_connected' NOT NULL,
	"last_success_at" timestamp with time zone,
	"latest_business_date" text,
	"next_planned_at" timestamp with time zone,
	"cursor" text,
	"error_message" text,
	"coverage_note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "store_report_active_uq";--> statement-breakpoint
ALTER TABLE "promotion_binding" ADD COLUMN "master_link_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_binding" ADD COLUMN "master_link_version_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "master_link_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "publish_instance_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "source_code" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "raw_source_param" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "pub_param" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "source_detection_method" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "referrer_host" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "os" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "target_store" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "redirect_status" integer;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "test_flag" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "config_version" integer;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "collector_source" text DEFAULT 'first_party' NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "external_visit_id" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "geo_country" text;--> statement-breakpoint
ALTER TABLE "promotion_event" ADD COLUMN "geo_city" text;--> statement-breakpoint
ALTER TABLE "store_report" ADD COLUMN "source_code" text;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "master_link_version_id" uuid;--> statement-breakpoint
ALTER TABLE "promotion_channel_target" ADD CONSTRAINT "promotion_channel_target_master_link_id_promotion_master_link_id_fk" FOREIGN KEY ("master_link_id") REFERENCES "public"."promotion_master_link"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_master_link" ADD CONSTRAINT "promotion_master_link_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_master_link_version" ADD CONSTRAINT "promotion_master_link_version_master_link_id_promotion_master_link_id_fk" FOREIGN KEY ("master_link_id") REFERENCES "public"."promotion_master_link"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_channel_target_uq" ON "promotion_channel_target" USING btree ("master_link_id","source_code");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_channel_target_request_uq" ON "promotion_channel_target" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_ext_metric_request_uq" ON "promotion_external_metric" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_ext_metric_active_uq" ON "promotion_external_metric" USING btree ("canonical_key") WHERE "promotion_external_metric"."active" = true;--> statement-breakpoint
CREATE INDEX "promotion_ext_metric_window_idx" ON "promotion_external_metric" USING btree ("source","window_start","window_end");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_master_link_request_uq" ON "promotion_master_link" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_master_link_tracking_uq" ON "promotion_master_link" USING btree ("tracking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_master_link_slug_uq" ON "promotion_master_link" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_master_link_scope_uq" ON "promotion_master_link" USING btree ("project_id","app_id","activity_id","scope_key");--> statement-breakpoint
CREATE INDEX "promotion_master_link_content_idx" ON "promotion_master_link" USING btree ("content_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_link_version_no_uq" ON "promotion_master_link_version" USING btree ("master_link_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_link_version_request_uq" ON "promotion_master_link_version" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_platform_code_uq" ON "promotion_platform" USING btree ("source_code");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_platform_request_uq" ON "promotion_platform" USING btree ("request_id");--> statement-breakpoint
ALTER TABLE "promotion_binding" ADD CONSTRAINT "promotion_binding_master_link_id_promotion_master_link_id_fk" FOREIGN KEY ("master_link_id") REFERENCES "public"."promotion_master_link"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_event_ext_visit_uq" ON "promotion_event" USING btree ("external_visit_id") WHERE "promotion_event"."external_visit_id" is not null;--> statement-breakpoint
CREATE INDEX "promotion_event_source_idx" ON "promotion_event" USING btree ("source_code","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "store_report_active_uq" ON "store_report" USING btree ("campaign_code","platform","attribution",coalesce("entry_code", ''),coalesce("source_code", ''),"window_start","window_end","window_timezone") WHERE "store_report"."active" = true;