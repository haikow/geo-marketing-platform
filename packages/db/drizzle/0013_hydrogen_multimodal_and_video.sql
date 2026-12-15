ALTER TYPE "public"."generation_type" ADD VALUE 'viral_breakdown';--> statement-breakpoint
ALTER TYPE "public"."generation_type" ADD VALUE 'content_advice';--> statement-breakpoint
ALTER TYPE "public"."generation_type" ADD VALUE 'asset_draft';--> statement-breakpoint
ALTER TABLE "content_version" ADD COLUMN "content_format" text DEFAULT 'image_post' NOT NULL;--> statement-breakpoint
ALTER TABLE "content_version" ADD COLUMN "video_script" jsonb;--> statement-breakpoint
ALTER TABLE "content_version" ADD COLUMN "ai_advice" jsonb;--> statement-breakpoint
ALTER TABLE "viral_breakdown" ADD COLUMN "suggestion" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "viral_breakdown" ADD COLUMN "suggested_angles" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "viral_breakdown" ADD COLUMN "analyzed_by_model" text;