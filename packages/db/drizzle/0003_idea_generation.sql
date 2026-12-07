ALTER TYPE "public"."generation_type" ADD VALUE 'idea_draft';--> statement-breakpoint
ALTER TYPE "public"."generation_type" ADD VALUE 'idea_candidate';--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "creative_idea" text;