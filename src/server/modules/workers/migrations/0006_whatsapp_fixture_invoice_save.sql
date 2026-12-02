CREATE TABLE "worker_fixture"."invoice_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"path" text NOT NULL,
	"original_file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "invoice_files_invoice_id_unique" UNIQUE("invoice_id"),
	CONSTRAINT "invoice_files_path_unique" UNIQUE("path"),
	CONSTRAINT "fixture_invoice_file_bytes" CHECK ("worker_fixture"."invoice_files"."size" = octet_length("worker_fixture"."invoice_files"."bytes")
      and "worker_fixture"."invoice_files"."size" between 1 and 10485760 and "worker_fixture"."invoice_files"."sha256" = encode(sha256("worker_fixture"."invoice_files"."bytes"), 'hex')),
	CONSTRAINT "fixture_invoice_file_path" CHECK ("worker_fixture"."invoice_files"."mime_type" in ('application/pdf','image/jpeg','image/png')
      and "worker_fixture"."invoice_files"."path" = "worker_fixture"."invoice_files"."owner_id"::text || '/' || "worker_fixture"."invoice_files"."invoice_id"::text ||
        case "worker_fixture"."invoice_files"."mime_type" when 'image/jpeg' then '.jpg' when 'image/png' then '.png' else '.pdf' end)
);
--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "worker_fixture"."media" ADD COLUMN "original_file_name" text;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD COLUMN "saved_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD COLUMN "evidence" jsonb;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_files" ADD CONSTRAINT "fixture_file_invoice_scope_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."invoice_files" ADD CONSTRAINT "fixture_file_owner_scope_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."workspaces"("id","owner_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD CONSTRAINT "review_confirmation_saved_invoice_scope_fk" FOREIGN KEY ("workspace_id","saved_invoice_id") REFERENCES "public"."invoices"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_fixture"."review_confirmations" ADD CONSTRAINT "review_confirmations_saved_invoice_id_unique" UNIQUE("saved_invoice_id");