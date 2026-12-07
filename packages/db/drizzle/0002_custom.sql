ALTER TABLE "asset" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_request_uq" ON "asset" USING btree ("request_id");