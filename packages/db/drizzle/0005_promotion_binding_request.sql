ALTER TABLE "promotion_binding" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_binding_request_uq" ON "promotion_binding" USING btree ("request_id");