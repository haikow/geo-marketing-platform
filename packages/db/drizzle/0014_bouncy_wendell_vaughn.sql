CREATE TABLE "viral_comment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"parent_external_id" text,
	"author_external_id" text,
	"author_username" text DEFAULT '' NOT NULL,
	"is_author_reply" boolean DEFAULT false NOT NULL,
	"ip_location" text,
	"text" text NOT NULL,
	"like_count" integer,
	"reply_count" integer,
	"commented_at" timestamp with time zone,
	"highlight_matched" boolean DEFAULT false NOT NULL,
	"captured_at_text" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "viral_comment" ADD CONSTRAINT "viral_comment_post_id_viral_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."viral_post"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "viral_comment_post_external_uq" ON "viral_comment" USING btree ("post_id","external_id");--> statement-breakpoint
CREATE INDEX "viral_comment_post_likes_idx" ON "viral_comment" USING btree ("post_id","like_count");