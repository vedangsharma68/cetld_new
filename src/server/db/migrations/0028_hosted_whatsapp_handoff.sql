ALTER TABLE "hosted_whatsapp"."deliveries" DROP CONSTRAINT "hosted_delivery_consent_fk";--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."consent_grants" DROP CONSTRAINT "consent_grants_event_id_account_id_workspace_id_recipient_id_unique";--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" DROP CONSTRAINT "hosted_delivery_requires_consent";--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD COLUMN "consent_category" text GENERATED ALWAYS AS (case when "kind" = 'reminder' then 'reminder' else 'service' end) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."consent_grants" ADD CONSTRAINT "hosted_consent_grant_category_unique" UNIQUE("event_id","account_id","workspace_id","recipient_id","category");--> statement-breakpoint
-- Preserve receipt and attempt history. Previously invalid intents cannot be handed off.
UPDATE "hosted_whatsapp"."deliveries" AS d
SET "consent_event_id" = NULL,
    "state" = CASE d."state" WHEN 'queued' THEN 'blocked' WHEN 'handoff' THEN 'ambiguous' ELSE d."state" END,
    "lease_until" = CASE WHEN d."state" = 'handoff' THEN NULL ELSE d."lease_until" END
WHERE (d."consent_event_id" IS NULL AND d."state" IN ('queued', 'handoff'))
   OR (d."consent_event_id" IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM "hosted_whatsapp"."consent_grants" AS g
     WHERE (g."event_id",g."account_id",g."workspace_id",g."recipient_id",g."category") =
           (d."consent_event_id",d."account_id",d."workspace_id",d."recipient_id",d."consent_category")
   ));--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "hosted_delivery_consent_fk" FOREIGN KEY ("consent_event_id","account_id","workspace_id","recipient_id","consent_category") REFERENCES "hosted_whatsapp"."consent_grants"("event_id","account_id","workspace_id","recipient_id","category") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_whatsapp"."deliveries" ADD CONSTRAINT "hosted_delivery_requires_consent" CHECK ("hosted_whatsapp"."deliveries"."state" not in ('queued','handoff') or "hosted_whatsapp"."deliveries"."consent_event_id" is not null);
