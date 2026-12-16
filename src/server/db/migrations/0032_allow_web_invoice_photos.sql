ALTER TABLE "invoices" DROP CONSTRAINT "invoices_path_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_file_type_check";--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_path_check" CHECK ("invoices"."file_path" is null or "invoices"."file_path"="invoices"."owner_id"::text||'/'||"invoices"."id"::text||
        case "invoices"."mime_type" when 'image/jpeg' then '.jpg' when 'image/png' then '.png' when 'image/webp' then '.webp' else '.pdf' end);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_file_type_check" CHECK ("invoices"."mime_type" is null or "invoices"."mime_type" in ('application/pdf','image/jpeg','image/png','image/webp'));