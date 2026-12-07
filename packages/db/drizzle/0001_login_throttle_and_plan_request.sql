CREATE TABLE "login_throttle" (
	"username" text PRIMARY KEY NOT NULL,
	"failures" integer NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "publish_plan" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "publish_plan_request_uq" ON "publish_plan" USING btree ("request_id");