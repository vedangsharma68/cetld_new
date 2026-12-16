CREATE TABLE "worker_fixture"."media" (
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"media_id" text NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "media_workspace_id_recipient_id_media_id_unique" UNIQUE("workspace_id","recipient_id","media_id"),
	CONSTRAINT "media_size" CHECK (octet_length("worker_fixture"."media"."bytes") between 1 and 10485760),
	CONSTRAINT "media_mime" CHECK ("worker_fixture"."media"."mime_type" in ('image/jpeg','image/png','image/webp','application/pdf'))
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" DROP CONSTRAINT "inbox_kind";--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "callback_digest" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "media_id" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "media_type" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "invoice_review" jsonb;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "reply_text" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD COLUMN "fixture_phone" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."media" ADD CONSTRAINT "media_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "recipients_workspace_id_fixture_phone_unique" UNIQUE("workspace_id","fixture_phone");--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_media" CHECK (("worker_fixture"."inbox"."kind" = 'invoice_review' and "worker_fixture"."inbox"."media_id" is not null and "worker_fixture"."inbox"."media_type" is not null) or ("worker_fixture"."inbox"."kind" <> 'invoice_review' and "worker_fixture"."inbox"."media_id" is null and "worker_fixture"."inbox"."media_type" is null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_kind" CHECK (("worker_fixture"."inbox"."kind" = 'delivery_observed' and "worker_fixture"."inbox"."outbox_id" is not null) or ("worker_fixture"."inbox"."kind" in ('opt_out','ping','unsupported','invoice_review') and "worker_fixture"."inbox"."outbox_id" is null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "fixture_phone_e164" CHECK ("worker_fixture"."recipients"."fixture_phone" ~ '^\+[1-9][0-9]{6,14}$');