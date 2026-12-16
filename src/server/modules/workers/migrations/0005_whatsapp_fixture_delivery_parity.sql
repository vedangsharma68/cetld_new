CREATE TABLE "worker_fixture"."delivery_control" (
	"id" integer PRIMARY KEY NOT NULL,
	"admission_revision" text NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	CONSTRAINT "single_delivery_control" CHECK ("worker_fixture"."delivery_control"."id" = 1),
	CONSTRAINT "fixture_admission_hash" CHECK ("worker_fixture"."delivery_control"."admission_revision" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."delivery_control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "worker_fixture"."privacy_snapshots" (
	"workspace_id" uuid NOT NULL,
	"recipient_id" uuid PRIMARY KEY NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."privacy_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" DROP CONSTRAINT "outbox_state";--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" DROP CONSTRAINT "reminder_state";--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "provider_timestamp" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD COLUMN "frame" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_fixture"."receipts" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."receipts" ADD COLUMN "frame_digest" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" ADD COLUMN "approval" jsonb;--> statement-breakpoint
ALTER TABLE "worker_fixture"."privacy_snapshots" ADD CONSTRAINT "fixture_privacy_recipient_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "worker_fixture"."recipients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_lease_until_id_index" ON "worker_fixture"."outbox" USING btree ("lease_until","id") WHERE "worker_fixture"."outbox"."state" = 'handoff';--> statement-breakpoint
ALTER TABLE "worker_fixture"."inbox" ADD CONSTRAINT "inbox_delivery_status" CHECK ("worker_fixture"."inbox"."delivery_status" is null or
        ("worker_fixture"."inbox"."kind" = 'delivery_observed' and "worker_fixture"."inbox"."delivery_status" in ('sent','delivered','read','failed')));--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD CONSTRAINT "outbox_handoff_lease" CHECK (("worker_fixture"."outbox"."state" = 'handoff' and "worker_fixture"."outbox"."lease_token" is not null and "worker_fixture"."outbox"."lease_until" is not null)
         or ("worker_fixture"."outbox"."state" <> 'handoff' and "worker_fixture"."outbox"."lease_token" is null and "worker_fixture"."outbox"."lease_until" is null));--> statement-breakpoint
ALTER TABLE "worker_fixture"."outbox" ADD CONSTRAINT "outbox_state" CHECK ("worker_fixture"."outbox"."state" in ('queued','handoff','sent','blocked','failed','quarantined'));--> statement-breakpoint
ALTER TABLE "worker_fixture"."reminders" ADD CONSTRAINT "reminder_state" CHECK ("worker_fixture"."reminders"."state" in ('pending','queued','sent','blocked','failed','cancelled','quarantined'));
--> statement-breakpoint
-- Pin the database side independently of the running worker build.
INSERT INTO worker_fixture.delivery_control(id, admission_revision) VALUES (1, 'e1deba39d3a4c62d7a849a538e23315d068623f0bfcaa8556c8f210e5b72a8a9');
