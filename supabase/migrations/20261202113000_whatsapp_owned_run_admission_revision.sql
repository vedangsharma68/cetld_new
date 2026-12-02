begin;
set local lock_timeout='1s';
set local statement_timeout='5s';
-- Forward admission-only revision. No capture, index, backfill or data changes.
-- BEGIN GENERATED ADMISSION REVISION
create or replace function app.private_invoice_admission_revision() returns text
language sql immutable set search_path='' as $$select 'e1deba39d3a4c62d7a849a538e23315d068623f0bfcaa8556c8f210e5b72a8a9'::text$$;
revoke all on function app.private_invoice_admission_revision() from public,anon,authenticated,service_role;
-- END GENERATED ADMISSION REVISION
commit;
