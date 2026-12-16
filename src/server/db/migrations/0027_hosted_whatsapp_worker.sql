CREATE TABLE "hosted_whatsapp"."consent_grants" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "consent_grants_event_id_account_id_workspace_id_recipient_id_unique" UNIQUE("event_id","account_id","workspace_id","recipient_id"),
	CONSTRAINT "hosted_consent_category" CHECK ("hosted_whatsapp"."consent_grants"."category" in ('service', 'reminder'))
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."consent_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."reminder_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"approval_reference" text NOT NULL,
	"phone" text NOT NULL,
	"invoice_revision" integer NOT NULL,
	"automation_version" text NOT NULL,
	"catalog_revision" text NOT NULL,
	"body" text NOT NULL,
	"parameters" jsonb NOT NULL,
	"state" text DEFAULT 'approved' NOT NULL,
	CONSTRAINT "reminder_approvals_id_account_id_workspace_id_invoice_id_recipient_id_unique" UNIQUE("id","account_id","workspace_id","invoice_id","recipient_id"),
	CONSTRAINT "reminder_approvals_account_id_invoice_id_scheduled_for_unique" UNIQUE("account_id","invoice_id","scheduled_for"),
	CONSTRAINT "hosted_reminder_approval_state" CHECK ("hosted_whatsapp"."reminder_approvals"."state" in ('approved','queued','blocked')),
	CONSTRAINT "hosted_reminder_approval_ref" CHECK (length(btrim("hosted_whatsapp"."reminder_approvals"."approval_reference")) between 1 and 256 and "hosted_whatsapp"."reminder_approvals"."approved_at" <= "hosted_whatsapp"."reminder_approvals"."scheduled_for")
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."reminder_approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."worker_control" (
	"id" integer PRIMARY KEY NOT NULL,
	"admission_revision" text NOT NULL,
	"worker_paused" boolean DEFAULT false NOT NULL,
	"service_paused" boolean DEFAULT false NOT NULL,
	"owner_paused" boolean DEFAULT false NOT NULL,
	"media_paused" boolean DEFAULT false NOT NULL,
	"reminders_paused" boolean DEFAULT false NOT NULL,
	CONSTRAINT "hosted_whatsapp_control_singleton" CHECK ("hosted_whatsapp"."worker_control"."id" = 1 and "hosted_whatsapp"."worker_control"."admission_revision" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."worker_control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" DROP CONSTRAINT "hosted_whatsapp_event_state";--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD COLUMN "consent_event_id" uuid;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD COLUMN "reminder_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "available_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "owner_review" jsonb;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "review_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD COLUMN "result_code" text;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."consent_grants" ADD CONSTRAINT "hosted_consent_event_fk" FOREIGN KEY ("event_id","account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."events"("id","account_id","workspace_id","recipient_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."reminder_approvals" ADD CONSTRAINT "hosted_reminder_recipient_fk" FOREIGN KEY ("account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."recipients"("account_id","workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."reminder_approvals" ADD CONSTRAINT "hosted_reminder_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."reminder_approvals" ADD CONSTRAINT "hosted_reminder_owner_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hosted_consent_recipient_category" ON "hosted_whatsapp"."consent_grants" USING btree ("account_id","recipient_id","category");--> statement-breakpoint
CREATE INDEX "hosted_reminder_due" ON "hosted_whatsapp"."reminder_approvals" USING btree ("scheduled_for") WHERE "hosted_whatsapp"."reminder_approvals"."state" = 'approved';--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "hosted_delivery_consent_fk" FOREIGN KEY ("consent_event_id","account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."consent_grants"("event_id","account_id","workspace_id","recipient_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "hosted_delivery_reminder_fk" FOREIGN KEY ("reminder_approval_id","account_id","workspace_id","invoice_id","recipient_id") REFERENCES "hosted_whatsapp"."reminder_approvals"("id","account_id","workspace_id","invoice_id","recipient_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hosted_whatsapp_event_recovery" ON "hosted_whatsapp"."events" USING btree ("lease_until") WHERE "hosted_whatsapp"."events"."state" = 'processing';--> statement-breakpoint
CREATE INDEX "hosted_whatsapp_event_recipient_order" ON "hosted_whatsapp"."events" USING btree ("account_id","recipient_id","received_at","id");--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "deliveries_reminder_approval_id_unique" UNIQUE("reminder_approval_id");--> statement-breakpoint
-- Intents created by earlier candidate builds have no fresh consent witness.
UPDATE "hosted_whatsapp"."deliveries" SET "state" = 'blocked' WHERE "state" = 'queued';--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "hosted_delivery_requires_consent" CHECK ("hosted_whatsapp"."deliveries"."state" <> 'queued' or "hosted_whatsapp"."deliveries"."consent_event_id" is not null);--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD CONSTRAINT "hosted_whatsapp_event_lease" CHECK ("hosted_whatsapp"."events"."attempts" between 0 and 4 and
        ("hosted_whatsapp"."events"."state" = 'processing' and "hosted_whatsapp"."events"."lease_token" is not null and "hosted_whatsapp"."events"."lease_until" is not null
          or "hosted_whatsapp"."events"."state" <> 'processing' and "hosted_whatsapp"."events"."lease_token" is null and "hosted_whatsapp"."events"."lease_until" is null));--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD CONSTRAINT "hosted_whatsapp_review_pair" CHECK (("hosted_whatsapp"."events"."owner_review" is null) = ("hosted_whatsapp"."events"."review_expires_at" is null));--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD CONSTRAINT "hosted_whatsapp_event_state" CHECK ("hosted_whatsapp"."events"."state" in ('pending','processing','held','applied'));
--> statement-breakpoint
-- Independent admission revision installed with the worker schema.
INSERT INTO "hosted_whatsapp"."worker_control" ("id", "admission_revision") VALUES (1, 'e1deba39d3a4c62d7a849a538e23315d068623f0bfcaa8556c8f210e5b72a8a9');
