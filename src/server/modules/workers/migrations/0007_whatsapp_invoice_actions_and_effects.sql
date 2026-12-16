CREATE TABLE "worker_fixture"."invoice_effects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"expected_facts" text NOT NULL,
	"accounting_binding" jsonb,
	"approved_event_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"error_code" text,
	CONSTRAINT "invoice_effects_invoice_id_kind_unique" UNIQUE("invoice_id","kind"),
	CONSTRAINT "fixture_invoice_effect_facts" CHECK ("worker_fixture"."invoice_effects"."expected_facts" ~ '^[a-f0-9]{64}$' and "worker_fixture"."invoice_effects"."attempts" between 0 and 5),
	CONSTRAINT "fixture_invoice_effect_state" CHECK (
    ("worker_fixture"."invoice_effects"."kind" = 'private_bucket' and "worker_fixture"."invoice_effects"."state" in ('pending','done','review') and "worker_fixture"."invoice_effects"."approved_event_id" is null and "worker_fixture"."invoice_effects"."accounting_binding" is null)
    or ("worker_fixture"."invoice_effects"."kind" = 'accounting' and (
      ("worker_fixture"."invoice_effects"."state" = 'awaiting_approval' and "worker_fixture"."invoice_effects"."approved_event_id" is null)
      or ("worker_fixture"."invoice_effects"."state" in ('pending','dispatching','done','review') and "worker_fixture"."invoice_effects"."approved_event_id" is not null and "worker_fixture"."invoice_effects"."accounting_binding" is not null)
    )))
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_effects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."invoice_turns" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"subject" text NOT NULL,
	"content_digest" text NOT NULL,
	"request" jsonb,
	"reminder_id" uuid,
	"report" text,
	"decided_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "invoice_turns_decided_by_unique" UNIQUE("decided_by"),
	CONSTRAINT "invoice_turns_reminder_id_report_unique" UNIQUE("reminder_id","report"),
	CONSTRAINT "fixture_turn_content_digest" CHECK ("worker_fixture"."invoice_turns"."content_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "fixture_turn_shape" CHECK (
    ("worker_fixture"."invoice_turns"."subject" = 'reference' and "worker_fixture"."invoice_turns"."request" is null and "worker_fixture"."invoice_turns"."report" is null and "worker_fixture"."invoice_turns"."reminder_id" is null and "worker_fixture"."invoice_turns"."decided_by" is null)
    or ("worker_fixture"."invoice_turns"."subject" = 'proposal' and "worker_fixture"."invoice_turns"."request" is not null and "worker_fixture"."invoice_turns"."report" is null and "worker_fixture"."invoice_turns"."reminder_id" is null)
    or ("worker_fixture"."invoice_turns"."subject" = 'reminder_reply' and "worker_fixture"."invoice_turns"."request" is null and "worker_fixture"."invoice_turns"."report" is not null and "worker_fixture"."invoice_turns"."report" in ('reported_paid','need_more_time') and "worker_fixture"."invoice_turns"."reminder_id" is not null and "worker_fixture"."invoice_turns"."decided_by" is null)
  )
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" DROP CONSTRAINT "inbox_kind";--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" DROP CONSTRAINT "inbox_action_input";--> statement-breakpoint
DROP INDEX "worker_fixture"."inbox_workspace_id_recipient_id_created_at_id_index";--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_effects" ADD CONSTRAINT "fixture_effect_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_effects" ADD CONSTRAINT "fixture_effect_recipient_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_effects" ADD CONSTRAINT "fixture_effect_approval_fk" FOREIGN KEY ("workspace_id","recipient_id","approved_event_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_turns" ADD CONSTRAINT "fixture_turn_event_fk" FOREIGN KEY ("workspace_id","recipient_id","event_id") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_turns" ADD CONSTRAINT "fixture_turn_decision_fk" FOREIGN KEY ("workspace_id","recipient_id","decided_by") REFERENCES "worker_fixture"."inbox"("workspace_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_turns" ADD CONSTRAINT "fixture_turn_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_turns" ADD CONSTRAINT "fixture_turn_reminder_fk" FOREIGN KEY ("workspace_id","reminder_id") REFERENCES "worker_fixture"."reminders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_workspace_id_recipient_id_created_at_id_index" ON "worker_fixture"."inbox" USING btree ("workspace_id","recipient_id","created_at","id") WHERE "worker_fixture"."inbox"."kind" in ('invoice_review','review_choice','review_action','invoice_command','customer_status');--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_kind" CHECK (("worker_fixture"."inbox"."kind" = 'delivery_observed' and "worker_fixture"."inbox"."outbox_id" is not null) or ("worker_fixture"."inbox"."kind" in ('opt_out','ping','unsupported','invoice_review','review_choice','review_action','customer_status','invoice_command') and "worker_fixture"."inbox"."outbox_id" is null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_action_input" CHECK (("worker_fixture"."inbox"."kind" in ('review_action','customer_status','invoice_command') and "worker_fixture"."inbox"."action_input" is not null and jsonb_typeof("worker_fixture"."inbox"."action_input") = 'object'
            and coalesce(("worker_fixture"."inbox"."kind" = 'customer_status' and "worker_fixture"."inbox"."action_input"->>'kind' = 'customer_status')
              or ("worker_fixture"."inbox"."kind" = 'invoice_command' and "worker_fixture"."inbox"."action_input"->>'kind' in ('invoice_command','invoice_decision','reminder_reply'))
              or ("worker_fixture"."inbox"."kind" = 'review_action' and "worker_fixture"."inbox"."action_input"->>'kind' in ('button','confirm','correction')), false))
          or ("worker_fixture"."inbox"."kind" not in ('review_action','customer_status','invoice_command') and "worker_fixture"."inbox"."action_input" is null));