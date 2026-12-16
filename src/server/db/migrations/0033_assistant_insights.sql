CREATE TABLE "assistant_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"prompt" text NOT NULL,
	"answer" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_insight_request_key" UNIQUE("workspace_id","request_id"),
	CONSTRAINT "assistant_insight_prompt_check" CHECK ("assistant_insights"."prompt" in ('priorities', 'monthly_collections')),
	CONSTRAINT "assistant_insight_answer_length_check" CHECK (length("assistant_insights"."answer") between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "assistant_insights" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_insights" ADD CONSTRAINT "assistant_insights_workspace_id_owner_id_workspaces_id_owner_id_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_insight_history_idx" ON "assistant_insights" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);