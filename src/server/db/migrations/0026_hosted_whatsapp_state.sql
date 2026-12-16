CREATE SCHEMA "hosted_whatsapp";
--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"waba_id" text NOT NULL,
	"phone_number_id" text NOT NULL,
	"intake_since" timestamp with time zone NOT NULL,
	"intake_enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "accounts_id_workspace_id_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "accounts_waba_id_phone_number_id_unique" UNIQUE("waba_id","phone_number_id"),
	CONSTRAINT "hosted_whatsapp_account_ids" CHECK ("hosted_whatsapp"."accounts"."waba_id" ~ '^[0-9]{1,32}$' and "hosted_whatsapp"."accounts"."phone_number_id" ~ '^[0-9]{1,32}$')
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"invoice_id" uuid,
	"source_event_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"frame" text NOT NULL,
	"frame_digest" text NOT NULL,
	"admission_revision" text NOT NULL,
	"available_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempt_token" uuid,
	"provider_message_id" text,
	"accepted_at" timestamp with time zone,
	CONSTRAINT "deliveries_account_id_provider_message_id_unique" UNIQUE("account_id","provider_message_id"),
	CONSTRAINT "deliveries_account_id_source_event_id_unique" UNIQUE("account_id","source_event_id"),
	CONSTRAINT "hosted_whatsapp_delivery_kind" CHECK (("hosted_whatsapp"."deliveries"."kind" = 'reply' and "hosted_whatsapp"."deliveries"."source_event_id" is not null) or ("hosted_whatsapp"."deliveries"."kind" = 'reminder' and "hosted_whatsapp"."deliveries"."invoice_id" is not null)),
	CONSTRAINT "hosted_whatsapp_delivery_state" CHECK ("hosted_whatsapp"."deliveries"."state" in ('queued','blocked','handoff','accepted','ambiguous','failed','delivered','read')),
	CONSTRAINT "hosted_whatsapp_delivery_fingerprints" CHECK ("hosted_whatsapp"."deliveries"."frame_digest" ~ '^[a-f0-9]{64}$' and "hosted_whatsapp"."deliveries"."admission_revision" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "hosted_whatsapp_delivery_attempt" CHECK ("hosted_whatsapp"."deliveries"."attempts" >= 0 and ("hosted_whatsapp"."deliveries"."state" not in ('handoff','ambiguous') or "hosted_whatsapp"."deliveries"."attempt_token" is not null)),
	CONSTRAINT "hosted_whatsapp_delivery_acceptance" CHECK (("hosted_whatsapp"."deliveries"."provider_message_id" is null) = ("hosted_whatsapp"."deliveries"."accepted_at" is null) and ("hosted_whatsapp"."deliveries"."state" not in ('accepted','delivered','read') or "hosted_whatsapp"."deliveries"."accepted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid,
	"provider_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT '' NOT NULL,
	"phone" text NOT NULL,
	"provider_timestamp" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"digest" text NOT NULL,
	"payload" jsonb NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "events_account_id_kind_provider_id_status_unique" UNIQUE("account_id","kind","provider_id","status"),
	CONSTRAINT "events_id_account_id_workspace_id_recipient_id_unique" UNIQUE("id","account_id","workspace_id","recipient_id"),
	CONSTRAINT "hosted_whatsapp_event_kind" CHECK (("hosted_whatsapp"."events"."kind" = 'message' and "hosted_whatsapp"."events"."status" = '') or ("hosted_whatsapp"."events"."kind" = 'status' and "hosted_whatsapp"."events"."status" in ('sent','delivered','read','failed'))),
	CONSTRAINT "hosted_whatsapp_event_state" CHECK ("hosted_whatsapp"."events"."state" in ('pending','held','applied')),
	CONSTRAINT "hosted_whatsapp_event_digest" CHECK ("hosted_whatsapp"."events"."digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"owner_id" uuid,
	"customer_id" uuid,
	"verified_at" timestamp with time zone NOT NULL,
	"verification_reference" text NOT NULL,
	"service_consented_at" timestamp with time zone,
	"reminder_consented_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "recipients_account_id_phone_unique" UNIQUE("account_id","phone"),
	CONSTRAINT "recipients_account_id_workspace_id_id_unique" UNIQUE("account_id","workspace_id","id"),
	CONSTRAINT "hosted_whatsapp_recipient_subject" CHECK (num_nonnulls("hosted_whatsapp"."recipients"."owner_id", "hosted_whatsapp"."recipients"."customer_id") = 1),
	CONSTRAINT "hosted_whatsapp_recipient_phone" CHECK ("hosted_whatsapp"."recipients"."phone" ~ '^[+][1-9][0-9]{6,14}$'),
	CONSTRAINT "hosted_whatsapp_verification_reference" CHECK (length(btrim("hosted_whatsapp"."recipients"."verification_reference")) between 1 and 256)
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."recipients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hosted_whatsapp"."suppressions" (
	"account_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"event_id" uuid NOT NULL,
	"suppressed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "suppressions_account_id_phone_pk" PRIMARY KEY("account_id","phone")
);
--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."accounts" ADD CONSTRAINT "accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "deliveries_account_id_workspace_id_recipient_id_recipients_account_id_workspace_id_id_fk" FOREIGN KEY ("account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."recipients"("account_id","workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "deliveries_source_event_id_account_id_workspace_id_recipient_id_events_id_account_id_workspace_id_recipient_id_fk" FOREIGN KEY ("source_event_id","account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."events"("id","account_id","workspace_id","recipient_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "deliveries_workspace_id_invoice_id_invoices_workspace_id_id_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD CONSTRAINT "events_account_id_workspace_id_accounts_id_workspace_id_fk" FOREIGN KEY ("account_id","workspace_id") REFERENCES "hosted_whatsapp"."accounts"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."events" ADD CONSTRAINT "events_account_id_workspace_id_recipient_id_recipients_account_id_workspace_id_id_fk" FOREIGN KEY ("account_id","workspace_id","recipient_id") REFERENCES "hosted_whatsapp"."recipients"("account_id","workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."recipients" ADD CONSTRAINT "recipients_account_id_workspace_id_accounts_id_workspace_id_fk" FOREIGN KEY ("account_id","workspace_id") REFERENCES "hosted_whatsapp"."accounts"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."recipients" ADD CONSTRAINT "recipients_workspace_id_owner_id_workspaces_id_owner_id_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."recipients" ADD CONSTRAINT "recipients_workspace_id_customer_id_customers_workspace_id_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."suppressions" ADD CONSTRAINT "suppressions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "hosted_whatsapp"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."suppressions" ADD CONSTRAINT "suppressions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "hosted_whatsapp"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hosted_whatsapp_invoice_delivery" ON "hosted_whatsapp"."deliveries" USING btree ("workspace_id","invoice_id");--> statement-breakpoint
CREATE INDEX "hosted_whatsapp_pending_events" ON "hosted_whatsapp"."events" USING btree ("received_at") WHERE "hosted_whatsapp"."events"."state" = 'pending';