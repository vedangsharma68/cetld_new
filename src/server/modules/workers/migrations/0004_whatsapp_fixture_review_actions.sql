CREATE TABLE "worker_fixture"."review_confirmations" (
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"source_id" uuid PRIMARY KEY NOT NULL,
	"approved_review_id" uuid NOT NULL,
	"confirmation_event_id" uuid NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"invoice" jsonb NOT NULL,
	CONSTRAINT "review_confirmations_confirmation_event_id_unique" UNIQUE("confirmation_event_id")
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."workspace_suppressions" (
	"workspace_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"source_message_id" text,
	"suppressed_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "workspace_suppressions_workspace_id_phone_unique" UNIQUE("workspace_id","phone")
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."workspace_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" DROP CONSTRAINT "inbox_kind";--> statement-breakpoint
DROP INDEX "worker_fixture"."inbox_workspace_id_recipient_id_created_at_id_index";--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "reply_buttons" jsonb;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "review_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "prompt_for_review_id" uuid;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "action_input" jsonb;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_workspace_id_recipient_id_id_unique" UNIQUE("workspace_id","recipient_id","id");--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD CONSTRAINT "review_confirmation_source_scope_fk" FOREIGN KEY ("workspace_id","recipient_id","source_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD CONSTRAINT "review_confirmation_approved_scope_fk" FOREIGN KEY ("workspace_id","recipient_id","approved_review_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD CONSTRAINT "review_confirmation_event_scope_fk" FOREIGN KEY ("workspace_id","recipient_id","confirmation_event_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."workspace_suppressions" ADD CONSTRAINT "workspace_suppressions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_review_prompt_scope_fk" FOREIGN KEY ("workspace_id","recipient_id","prompt_for_review_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_workspace_id_recipient_id_created_at_id_index" ON "worker_fixture"."inbox" USING btree ("workspace_id","recipient_id","created_at","id") WHERE "worker_fixture"."inbox"."kind" in ('invoice_review','review_choice','review_action');--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_action_input" CHECK (("worker_fixture"."inbox"."kind" in ('review_action','customer_status') and "worker_fixture"."inbox"."action_input" is not null and jsonb_typeof("worker_fixture"."inbox"."action_input") = 'object'
            and coalesce(("worker_fixture"."inbox"."kind" = 'customer_status' and "worker_fixture"."inbox"."action_input"->>'kind' = 'customer_status')
              or ("worker_fixture"."inbox"."kind" = 'review_action' and "worker_fixture"."inbox"."action_input"->>'kind' in ('button','confirm','correction')), false))
          or ("worker_fixture"."inbox"."kind" not in ('review_action','customer_status') and "worker_fixture"."inbox"."action_input" is null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_kind" CHECK (("worker_fixture"."inbox"."kind" = 'delivery_observed' and "worker_fixture"."inbox"."outbox_id" is not null) or ("worker_fixture"."inbox"."kind" in ('opt_out','ping','unsupported','invoice_review','review_choice','review_action','customer_status') and "worker_fixture"."inbox"."outbox_id" is null));