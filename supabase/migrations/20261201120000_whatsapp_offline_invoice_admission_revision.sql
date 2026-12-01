begin;
set local lock_timeout='1s';
set local statement_timeout='5s';
-- Forward admission-only revision. No capture, index, backfill or data changes.
-- BEGIN GENERATED ADMISSION REVISION
create or replace function app.private_invoice_admission_revision() returns text
language sql immutable set search_path='' as $$select 'f8721745a0de489313063db7dfc1b4aa8431ceb93ae070e24e157aa0b4c89baa'::text$$;
revoke all on function app.private_invoice_admission_revision() from public,anon,authenticated,service_role;
-- END GENERATED ADMISSION REVISION
commit;
