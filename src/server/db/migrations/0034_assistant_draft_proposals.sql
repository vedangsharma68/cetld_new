CREATE TABLE "assistant_draft_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"input_digest" text NOT NULL,
	"draft" jsonb NOT NULL,
	"source" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"invoice_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "assistant_draft_proposal_request_key" UNIQUE("workspace_id","request_id"),
	CONSTRAINT "assistant_draft_state_check" CHECK ("assistant_draft_proposals"."state" in ('pending', 'confirmed', 'cancelled', 'expired')),
	CONSTRAINT "assistant_draft_source_check" CHECK ("assistant_draft_proposals"."source" in ('form', 'model')),
	CONSTRAINT "assistant_draft_invoice_state_check" CHECK (("assistant_draft_proposals"."state" = 'confirmed') = ("assistant_draft_proposals"."invoice_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "assistant_draft_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_draft_proposals" ADD CONSTRAINT "assistant_draft_proposals_workspace_owner_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_draft_proposals" ADD CONSTRAINT "assistant_draft_proposals_workspace_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_draft_pending_per_workspace" ON "assistant_draft_proposals" USING btree ("workspace_id") WHERE "assistant_draft_proposals"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "assistant_draft_history_idx" ON "assistant_draft_proposals" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);