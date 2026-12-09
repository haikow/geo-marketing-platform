CREATE TABLE "creator_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"creator_id" uuid NOT NULL,
	"request_id" uuid,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"happened_at" timestamp with time zone NOT NULL,
	"from_status" text,
	"to_status" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creator" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"username" text NOT NULL,
	"handle_key" text NOT NULL,
	"display_name" text DEFAULT '' NOT NULL,
	"profile_url" text,
	"external_id" text,
	"followers" integer,
	"bio" text DEFAULT '' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"contact" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"owner_id" text,
	"next_follow_up_date" text,
	"last_contact_at" timestamp with time zone,
	"note" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"created_by" text NOT NULL,
	"request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viral_breakdown" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"hook" text DEFAULT '' NOT NULL,
	"structure" text DEFAULT '' NOT NULL,
	"rhythm" text DEFAULT '' NOT NULL,
	"visual" text DEFAULT '' NOT NULL,
	"bgm" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viral_import_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_dir" text NOT NULL,
	"actor_id" text,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viral_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"width" integer,
	"height" integer
);
--> statement-breakpoint
CREATE TABLE "viral_post" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"permalink" text,
	"shortcode" text,
	"post_type" text NOT NULL,
	"product_type" text DEFAULT '' NOT NULL,
	"owner_external_id" text,
	"owner_username" text NOT NULL,
	"creator_id" uuid,
	"caption" text DEFAULT '' NOT NULL,
	"published_at" timestamp with time zone,
	"video_duration_ms" integer,
	"width" integer,
	"height" integer,
	"like_count" integer,
	"comment_count" integer,
	"repost_count" integer,
	"share_count" integer,
	"save_count" integer,
	"play_count" integer,
	"score" double precision,
	"hot_rank" integer,
	"sources" text[] DEFAULT '{}' NOT NULL,
	"archived_at" timestamp with time zone,
	"captured_at_text" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_imported_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "creator_event" ADD CONSTRAINT "creator_event_creator_id_creator_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creator"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viral_breakdown" ADD CONSTRAINT "viral_breakdown_post_id_viral_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."viral_post"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viral_media" ADD CONSTRAINT "viral_media_post_id_viral_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."viral_post"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viral_post" ADD CONSTRAINT "viral_post_creator_id_creator_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creator"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_event_request_uq" ON "creator_event" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "creator_event_creator_idx" ON "creator_event" USING btree ("creator_id","happened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_platform_handle_uq" ON "creator" USING btree ("platform","handle_key");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_request_uq" ON "creator" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "creator_status_idx" ON "creator" USING btree ("status");--> statement-breakpoint
CREATE INDEX "creator_owner_idx" ON "creator" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viral_breakdown_owner_uq" ON "viral_breakdown" USING btree ("post_id","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viral_import_batch_request_uq" ON "viral_import_batch" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viral_media_key_uq" ON "viral_media" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "viral_media_post_idx" ON "viral_media" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "viral_post_platform_external_uq" ON "viral_post" USING btree ("platform","external_id");--> statement-breakpoint
CREATE INDEX "viral_post_creator_idx" ON "viral_post" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "viral_post_owner_idx" ON "viral_post" USING btree ("platform","owner_username");