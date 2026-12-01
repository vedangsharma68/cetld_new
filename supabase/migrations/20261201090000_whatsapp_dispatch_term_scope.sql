begin;
set local lock_timeout='1s';
set local statement_timeout='5s';

-- Keep the complete legacy snapshot for rolling deploys. Separate keys by
-- source scope after the same ownership checks. A key with any local source
-- remains local, even when foreign workspaces retained it too.
create or replace function public.whatsapp_dispatch_privacy_snapshot(p_workspace_id uuid,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare recipient uuid;allowed text[];terms text[];local_terms text[];identities text[];owner_scope boolean:=false;revision bytea;memo_write boolean;
begin
 -- EXECUTE is restricted to service_role below; authenticated/anon cannot enter.
 if not coalesce((select count(*)=4 and bool_and(complete) from public.whatsapp_private_invoice_backfill),false) then
   raise exception 'Recipient privacy snapshot is not ready' using errcode='55000';
 end if;
 perform app.ensure_private_dispatch_index();
 revision:=sha256(convert_to(app.private_invoice_canonical_revision(),'UTF8'));
 memo_write:=pg_try_advisory_xact_lock(1128617036,1146310723);
 if p_workspace_id is not null then
   -- Same consent-independent owner proof used by resolveOwnerIdentity:
   -- current owner membership, current configured phone, actual code verification.
   select exists(select 1 from public.workspaces w
     join public.workspace_settings s on s.workspace_id=w.id and s.whatsapp_owner_phone=p_phone
     join public.workspace_members m on m.workspace_id=w.id and m.user_id=w.owner_id and m.role='owner'
     join public.whatsapp_owner_verifications v on v.workspace_id=w.id and v.requested_by=w.owner_id and v.phone=p_phone and v.verified_at is not null
     where w.id=p_workspace_id) into owner_scope;
   if not owner_scope then
     -- A removed binding owns no customer fields. Fixed consent confirmations
     -- still pass through the boundary and their existing inbound authority;
     -- multiple bindings remain an error rather than an ownership grant.
     recipient := (select id from public.customers where workspace_id=p_workspace_id and phone=p_phone);
   end if;
 end if;
 with documents as (
 select to_jsonb(c) doc from public.customers c where c.workspace_id=p_workspace_id and c.id=recipient
 union all select jsonb_build_object('business_name',s.business_name) from public.workspace_settings s where s.workspace_id=p_workspace_id
 union all select jsonb_build_object('remaining',greatest(0,i.total_amount-coalesce(i.amount_paid,0))) from public.invoices i where i.workspace_id=p_workspace_id and i.customer_id=recipient
 union all select to_jsonb(f) from public.invoice_files f join public.invoices i on i.id=f.invoice_id and i.workspace_id=f.workspace_id where i.workspace_id=p_workspace_id and i.customer_id=recipient
 union all select (to_jsonb(i)-'metadata'-'notes')||jsonb_build_object('invoice_direction',i.metadata->'invoice_direction','printed_invoice_number',i.metadata->'printed_invoice_number','source_invoice_number',i.metadata->'source_invoice_number') from public.invoices i where i.workspace_id=p_workspace_id and i.customer_id=recipient
 ), leaves as materialized (select distinct v#>>'{}' value from documents,jsonb_path_query(doc,'strict $.** ? (@.type() == "string" || @.type() == "number")')v), approval_words as (
 select app.private_invoice_normalize(x.value) value from public.invoices i
 cross join lateral (values(i.metadata->>'approved_reminder_text'),(i.metadata#>>'{approved_reminder_delivery,body}')) x(value)
 where i.workspace_id=p_workspace_id and i.customer_id=recipient and x.value is not null
 ), review_parties as (
 -- Review provenance is established by the approved field, just as an origin:
 -- tag establishes retained provenance. Main parses it without reclassification.
 select distinct k from approval_words cross join lateral unnest(app.private_dispatch_aliases(p_workspace_id,value,'origin-tagged',revision,memo_write)) k where k like 'party:%'
 ), independent_parties as (
 select p.party_key k from review_parties r
 join app.private_dispatch_customer_parties p on p.party_hash=sha256(convert_to(r.k,'UTF8')) and p.party_key=r.k
 union select w.party_key from review_parties r
 join app.private_dispatch_witnesses w on w.party_hash=sha256(convert_to(r.k,'UTF8')) and w.party_key=r.k
 where not exists(select 1 from approval_words a where a.value=w.source_value)
 ), keys as (
 select k from leaves cross join lateral unnest(app.private_dispatch_aliases(p_workspace_id,app.private_invoice_normalize(value),'generic',revision,memo_write)) k
 union select k from public.customers c cross join lateral unnest(app.private_dispatch_aliases(c.workspace_id,app.private_invoice_normalize(c.name),'party',revision,memo_write)) k where c.workspace_id=p_workspace_id and c.id=recipient
 union select k from public.invoices i cross join lateral unnest(app.private_dispatch_aliases(i.workspace_id,app.private_invoice_normalize(i.metadata->>'client_name'),'party',revision,memo_write)) k where i.workspace_id=p_workspace_id and i.customer_id=recipient
 union select k from public.workspace_settings s cross join lateral unnest(app.private_dispatch_aliases(s.workspace_id,app.private_invoice_normalize(s.business_name),'party',revision,memo_write)) k where s.workspace_id=p_workspace_id
 -- An owned review's complete prose is not itself a foreign field. This
 -- certifies only whole-field equality, never its numbers, dates or parties:
 -- foreign values embedded in reviewed words remain in the forbidden index.
 union select value from approval_words
 union select k from approval_words cross join lateral unnest(app.private_dispatch_aliases(p_workspace_id,value,'generic',revision,memo_write)) k where k like 'identifier:%'
 union select k from review_parties where not exists(select 1 from independent_parties p where p.k=review_parties.k)
 -- Existing verified-owner authority is workspace-wide (invoice-store.mjs).
 -- These remain ordinary allowed keys, not a dispatch or scanner exemption.
 union select t.term from public.whatsapp_private_invoice_terms t
 where t.workspace_id=p_workspace_id and owner_scope
 ) select array_agg(distinct k) into allowed from keys;
 -- Include foreign workspaces too: even owners may disclose only their scope.
 -- Whole-field aliases may have different renderings (125.00 versus 125).
 -- A raw field is owned only when it has an owned canonical key and EVERY
 -- canonical key agrees. Unknown keys or a foreign member keep it protected.
 -- Only actual origins need origin projection. Typed canonical terms used to
 -- execute the entire parser before their result was discarded by CASE.
 with owned as materialized (select distinct k,sha256(convert_to(k,'UTF8')) hash from unnest(coalesce(allowed,array[]::text[]))k),
 owned_raw as materialized (
  select e.workspace_id,e.source_hash,e.term_hash,g.term from owned o join app.private_dispatch_raw_edges e on e.key_hash=o.hash and e.key=o.k
  join app.private_dispatch_global_keys g on g.workspace_id=e.workspace_id and g.source_hash=e.source_hash and g.term_hash=e.term_hash
  group by e.workspace_id,e.source_hash,e.term_hash,g.term,g.alias_count having count(*)=g.alias_count
 ), forbidden as (
  select g.term_hash,g.term,bool_or(g.workspace_id is not distinct from p_workspace_id) local
  from app.private_dispatch_global_keys g
  where not exists(select 1 from owned o where o.hash=g.term_hash and o.k=g.term)
   and not exists(select 1 from owned_raw r where r.term_hash=g.term_hash and r.term=g.term)
  group by g.term_hash,g.term
 ) select array_agg(f.term),array_agg(f.term) filter(where f.local)
   into terms,local_terms from forbidden f;
 -- Only schema-declared opaque identities can consume numeric subcomponents.
 -- Free text (addresses, names, notes, approvals) is never an identity certificate.
 with source_ids as (
 select c.id::text value from public.customers c where c.workspace_id=p_workspace_id and (c.id=recipient or owner_scope)
 union select x.value from public.invoices i cross join lateral (values(i.id::text),(i.invoice_number),(i.metadata->>'printed_invoice_number'),(i.metadata->>'source_invoice_number')) x(value) where i.workspace_id=p_workspace_id and (i.customer_id=recipient or owner_scope)
 union select x.value from public.invoice_files f join public.invoices i on i.workspace_id=f.workspace_id and i.id=f.invoice_id cross join lateral (values(f.id::text),(f.storage_path)) x(value) where i.workspace_id=p_workspace_id and (i.customer_id=recipient or owner_scope)
 ) select array_agg(distinct k) into identities from source_ids cross join lateral unnest(app.private_dispatch_aliases(p_workspace_id,app.private_invoice_normalize(value),'generic',revision,memo_write)) k where k like 'identifier:%' and substring(k from 12) ~ '[0-9]' and substring(k from 12) ~ '[a-z]';
 return jsonb_build_object('files',coalesce((select jsonb_agg(to_jsonb(f)) from public.invoice_files f join public.invoices i on i.workspace_id=f.workspace_id and i.id=f.invoice_id where i.workspace_id=p_workspace_id and i.customer_id=recipient),'[]'::jsonb),'values',coalesce(allowed,array[]::text[]),'terms',coalesce(terms,array[]::text[]),'localTerms',coalesce(local_terms,array[]::text[]),'identifiers',coalesce(identities,array[]::text[]));
end $$;
revoke all on function public.whatsapp_dispatch_privacy_snapshot(uuid,text) from public,anon,authenticated;
grant execute on function public.whatsapp_dispatch_privacy_snapshot(uuid,text) to service_role;

-- BEGIN GENERATED ADMISSION REVISION
create or replace function app.private_invoice_admission_revision() returns text
language sql immutable set search_path='' as $$select '0f7738b36e742a9178a1d8acd6eab6da1ea4ab6da11939fd413fb153f2c930e3'::text$$;
revoke all on function app.private_invoice_admission_revision() from public,anon,authenticated,service_role;
-- END GENERATED ADMISSION REVISION
commit;
