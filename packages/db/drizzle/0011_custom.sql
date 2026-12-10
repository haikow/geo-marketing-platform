DROP INDEX "promotion_event_ext_visit_uq";--> statement-breakpoint
ALTER TABLE "promotion_event" DROP COLUMN "external_visit_id";--> statement-breakpoint
ALTER TABLE "promotion_master_link" DROP COLUMN "shlink_short_code";--> statement-breakpoint
ALTER TABLE "promotion_master_link" DROP COLUMN "shlink_domain";--> statement-breakpoint
ALTER TABLE "promotion_master_link" DROP COLUMN "shlink_short_url";--> statement-breakpoint
ALTER TABLE "promotion_master_link" DROP COLUMN "shlink_synced_at";--> statement-breakpoint
ALTER TABLE "promotion_master_link" DROP COLUMN "shlink_sync_error";