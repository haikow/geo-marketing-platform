CREATE TABLE "asset_clip" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"owner_id" text,
	"title" text NOT NULL,
	"scene_desc" text DEFAULT '' NOT NULL,
	"role" text DEFAULT 'product_demo' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"start_sec" double precision DEFAULT 0 NOT NULL,
	"end_sec" double precision DEFAULT 3 NOT NULL,
	"duration_sec" double precision DEFAULT 3 NOT NULL,
	"request_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shooting_order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"viral_post_id" uuid,
	"product_id" uuid,
	"title" text NOT NULL,
	"focus_note" text DEFAULT '' NOT NULL,
	"props_checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"bgm_note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"total_duration_sec" double precision DEFAULT 0 NOT NULL,
	"original_asset_id" uuid,
	"remix_asset_id" uuid,
	"content_id" uuid,
	"request_id" uuid,
	"synthesize_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shooting_shot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"shot_no" integer NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"min_shoot_sec" double precision NOT NULL,
	"role" text DEFAULT 'product_demo' NOT NULL,
	"reference_desc" text DEFAULT '' NOT NULL,
	"shoot_instruction" text DEFAULT '' NOT NULL,
	"subtitle_text" text DEFAULT '' NOT NULL,
	"bound_clip_id" uuid,
	"bound_asset_id" uuid,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "creator" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "creator" ADD COLUMN "outreach_draft" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "asset_clip" ADD CONSTRAINT "asset_clip_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_order" ADD CONSTRAINT "shooting_order_viral_post_id_viral_post_id_fk" FOREIGN KEY ("viral_post_id") REFERENCES "public"."viral_post"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_order" ADD CONSTRAINT "shooting_order_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_order" ADD CONSTRAINT "shooting_order_original_asset_id_asset_id_fk" FOREIGN KEY ("original_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_order" ADD CONSTRAINT "shooting_order_remix_asset_id_asset_id_fk" FOREIGN KEY ("remix_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_order" ADD CONSTRAINT "shooting_order_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_shot" ADD CONSTRAINT "shooting_shot_order_id_shooting_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."shooting_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_shot" ADD CONSTRAINT "shooting_shot_bound_clip_id_asset_clip_id_fk" FOREIGN KEY ("bound_clip_id") REFERENCES "public"."asset_clip"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shooting_shot" ADD CONSTRAINT "shooting_shot_bound_asset_id_asset_id_fk" FOREIGN KEY ("bound_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_clip_owner_idx" ON "asset_clip" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "asset_clip_asset_idx" ON "asset_clip" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_clip_request_uq" ON "asset_clip" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "shooting_order_owner_idx" ON "shooting_order" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "shooting_order_viral_idx" ON "shooting_order" USING btree ("viral_post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shooting_order_request_uq" ON "shooting_order" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shooting_shot_order_no_uq" ON "shooting_shot" USING btree ("order_id","shot_no");--> statement-breakpoint
CREATE INDEX "shooting_shot_order_idx" ON "shooting_shot" USING btree ("order_id");