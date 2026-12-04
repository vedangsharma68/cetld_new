CREATE TABLE "worker_fixture"."consent_evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"source" text NOT NULL,
	"text_version" text NOT NULL,
	"categories" text[] NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_via" text
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."consent_evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."retained_queue" (
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"source_id" text NOT NULL,
	"source_key" text NOT NULL,
	"provider_message_id" text,
	"source_state" text NOT NULL,
	"attempts" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"disposition" text NOT NULL,
	CONSTRAINT "retained_queue_workspace_id_direction_source_id_unique" UNIQUE("workspace_id","direction","source_id"),
	CONSTRAINT "retained_queue_workspace_id_direction_source_key_unique" UNIQUE("workspace_id","direction","source_key")
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."retained_queue" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."phone_suppressions" (
	"phone" text PRIMARY KEY NOT NULL,
	"source_message_id" text,
	"suppressed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."phone_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ALTER COLUMN "consented_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD COLUMN "verification_id" uuid;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD COLUMN "categories" text[] DEFAULT array['invoice_updates','customer_service']::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_fixture"."consent_evidence" ADD CONSTRAINT "consent_evidence_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."retained_queue" ADD CONSTRAINT "retained_queue_workspace_id_recipient_id_recipients_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "recipients_workspace_id_owner_id_workspaces_id_owner_id_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" DROP COLUMN "fixture_review_owner";--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "recipients_verification_id_unique" UNIQUE("verification_id");--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "recipients_workspace_id_owner_id_unique" UNIQUE("workspace_id","owner_id");--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "fixture_recipient_subject" CHECK (("worker_fixture"."recipients"."customer_id" is not null and "worker_fixture"."recipients"."owner_id" is null and "worker_fixture"."recipients"."verification_id" is null and "worker_fixture"."recipients"."verified_at" is null)
          or ("worker_fixture"."recipients"."customer_id" is null and "worker_fixture"."recipients"."owner_id" is not null and "worker_fixture"."recipients"."fixture_phone" is not null and "worker_fixture"."recipients"."verification_id" is not null and "worker_fixture"."recipients"."verified_at" is not null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."recipients" ADD CONSTRAINT "fixture_consent_categories" CHECK ("worker_fixture"."recipients"."categories" <@ array['invoice_updates','customer_service']::text[] and array_position("worker_fixture"."recipients"."categories", null) is null);