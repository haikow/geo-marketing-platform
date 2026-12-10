DROP INDEX "publish_task_version_account_plan_uq";--> statement-breakpoint
ALTER TABLE "publish_plan" ADD COLUMN "placement" text DEFAULT 'feed' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD COLUMN "traffic_type" text DEFAULT 'organic' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_plan" ADD COLUMN "story_semi_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "placement" text DEFAULT 'feed' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "traffic_type" text DEFAULT 'organic' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "story_semi_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "approval_status" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "approval_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "approved_by" text;--> statement-breakpoint
ALTER TABLE "publish_task" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "publish_task_version_account_plan_uq" ON "publish_task" USING btree ("version_id","account_id","placement","plan_id");