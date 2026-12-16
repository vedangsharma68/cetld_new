CREATE SCHEMA "worker_fixture";
--> statement-breakpoint
CREATE TABLE "worker_fixture"."inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"outbox_id" uuid,
	"event_key" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"error_code" text,
	CONSTRAINT "inbox_workspace_id_event_key_unique" UNIQUE("workspace_id","event_key"),
	CONSTRAINT "inbox_kind" CHECK (("worker_fixture"."inbox"."kind" = 'delivery_observed' and "worker_fixture"."inbox"."outbox_id" is not null) or ("worker_fixture"."inbox"."kind" in ('opt_out','ping','unsupported') and "worker_fixture"."inbox"."outbox_id" is null)),
	CONSTRAINT "inbox_state" CHECK ("worker_fixture"."inbox"."state" in ('queued','done','review'))
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"reminder_id" uuid,
	"kind" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error_code" text,
	CONSTRAINT "outbox_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbox_workspace_id_kind_idempotency_key_unique" UNIQUE("workspace_id","kind","idempotency_key"),
	CONSTRAINT "outbox_reminder_id_unique" UNIQUE("reminder_id"),
	CONSTRAINT "outbox_kind" CHECK (("worker_fixture"."outbox"."kind" = 'reply' and "worker_fixture"."outbox"."reminder_id" is null) or ("worker_fixture"."outbox"."kind" = 'reminder' and "worker_fixture"."outbox"."reminder_id" = "worker_fixture"."outbox"."idempotency_key" and "worker_fixture"."outbox"."reminder_id" is not null)),
	CONSTRAINT "outbox_state" CHECK ("worker_fixture"."outbox"."state" in ('queued','sent','blocked','failed'))
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."receipts" (
	"outbox_id" uuid PRIMARY KEY NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"observed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "recipients_workspace_id_id_unique" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"revision" integer NOT NULL,
	"epoch" bigint NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	CONSTRAINT "reminders_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "reminders_workspace_id_invoice_id_scheduled_for_unique" UNIQUE("workspace_id","invoice_id","scheduled_for"),
	CONSTRAINT "reminder_state" CHECK ("worker_fixture"."reminders"."state" in ('pending','queued','sent','blocked','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_workspace_id_outbox_id_outbox_workspace_id_id_fk" FOREIGN KEY ("workspace_id","outbox_id") REFERENCES "worker_fixture"."outbox"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD CONSTRAINT "outbox_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD CONSTRAINT "outbox_workspace_id_reminder_id_reminders_workspace_id_id_fk" FOREIGN KEY ("workspace_id","reminder_id") REFERENCES "worker_fixture"."reminders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."receipts" ADD CONSTRAINT "receipts_outbox_id_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "worker_fixture"."outbox"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "recipients_workspace_id_customer_id_customers_workspace_id_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" ADD CONSTRAINT "reminders_workspace_id_invoice_id_invoices_workspace_id_id_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" ADD CONSTRAINT "reminders_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_created_at_id_index" ON "worker_fixture"."inbox" USING btree ("created_at","id") WHERE "worker_fixture"."inbox"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "inbox_finished_at_id_index" ON "worker_fixture"."inbox" USING btree ("finished_at","id") WHERE "worker_fixture"."inbox"."kind" = 'ping' and "worker_fixture"."inbox"."state" = 'done' and "worker_fixture"."inbox"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "outbox_available_at_id_index" ON "worker_fixture"."outbox" USING btree ("available_at","id") WHERE "worker_fixture"."outbox"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "reminders_scheduled_for_id_index" ON "worker_fixture"."reminders" USING btree ("scheduled_for","id") WHERE "worker_fixture"."reminders"."state" = 'pending';