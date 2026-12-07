ALTER TABLE "store_report" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "store_report_request_uq" ON "store_report" USING btree ("request_id");