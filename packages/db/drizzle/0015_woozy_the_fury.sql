ALTER TYPE "public"."generation_type" ADD VALUE 'viral_comment_insight' BEFORE 'content_advice';--> statement-breakpoint
ALTER TABLE "viral_breakdown" ADD COLUMN "comment_insight" jsonb;