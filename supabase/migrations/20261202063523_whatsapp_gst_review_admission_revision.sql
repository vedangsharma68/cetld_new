begin;
set local lock_timeout='1s';
set local statement_timeout='5s';
-- Forward admission-only revision. No capture, index, backfill or data changes.
-- BEGIN GENERATED ADMISSION REVISION
create or replace function app.private_invoice_admission_revision() returns text
language sql immutable set search_path='' as $$select 'c6edb7951169610cb2cf5a18a291a6c7f57fe7fe754798cec6f178b5e2f528cd'::text$$;
revoke all on function app.private_invoice_admission_revision() from public,anon,authenticated,service_role;
-- END GENERATED ADMISSION REVISION
commit;
