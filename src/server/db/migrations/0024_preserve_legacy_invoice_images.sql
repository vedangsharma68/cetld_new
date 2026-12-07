ALTER TABLE "invoices" DROP CONSTRAINT "invoices_pdf_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_path_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_uploaded_check";--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_file_type_check" CHECK ("invoices"."mime_type" is null or "invoices"."mime_type"='application/pdf' or
        ("invoices"."status"='uploaded' and "invoices"."mime_type" in ('image/jpeg','image/png')));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_path_check" CHECK ("invoices"."file_path" is null or "invoices"."file_path"="invoices"."owner_id"::text||'/'||"invoices"."id"::text||
        case "invoices"."mime_type" when 'image/jpeg' then '.jpg' when 'image/png' then '.png' else '.pdf' end);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_uploaded_check" CHECK ("invoices"."status"<>'uploaded' or ("invoices"."file_path" is not null and "invoices"."file_size" is not null and "invoices"."mime_type" is not null and "invoices"."uploaded_at" is not null));