#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';

// Scope the inventory to one workspace and to aliases identified in a
// failing admission diagnostic. Return hashes and evidence source types.
export function whatsappPrivateAliasAuditSQL({workspaceId, aliases} = {}) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId ?? '')
    || !Array.isArray(aliases) || !aliases.length || aliases.length > 50
    || aliases.some(alias => typeof alias !== 'string' || alias.length > 200
      || !/^(?:identifier|party(?:-native|-latin|-ref|-inferred)?):[^\x00-\x1f]+$/u.test(alias))) {
    throw new TypeError('Expected workspaceId and 1–50 canonical party or identifier aliases');
  }
  // Only base64 alphabet reaches the SQL literal. Preserve the exact
  // canonical spelling, including Unicode, without shell or SQL escaping.
  const input = Buffer.from(JSON.stringify({workspaceId, aliases})).toString('base64');
  return `
with input as (
  select convert_from(decode('${input}', 'base64'), 'UTF8')::jsonb request
), scope as (
  select w.id workspace_id, array(select jsonb_array_elements_text(request->'aliases')) aliases
    from input join public.workspaces w on w.id = (request->>'workspaceId')::uuid
), sources as materialized (
  select s.workspace_id, s.term_hash, s.keys, q.aliases
    from scope q join app.private_dispatch_sources s using (workspace_id)
    join public.whatsapp_private_invoice_terms t using (workspace_id, term_hash)
   where s.keys && q.aliases
), typed as materialized (
  select 'customer' source, jsonb_build_object('partyNames', jsonb_build_array(c.name,c.company_name)) doc
    from scope q join public.customers c using (workspace_id)
  union all
  select 'invoice', jsonb_build_object('invoiceNumber',i.invoice_number,'customerName',i.metadata->'client_name',
      'printedInvoiceNumber',i.metadata->'printed_invoice_number','sourceInvoiceNumber',i.metadata->'source_invoice_number')
    from scope q join public.invoices i using (workspace_id)
  union all
  select 'pending review', jsonb_build_object('invoice',p.action->'invoice','ownerProvidedFacts',p.action->'ownerProvidedFacts')
    from scope q join public.whatsapp_pending_actions p using (workspace_id)
   where p.action->>'type'='invoice_review_draft'
  union all
  select 'business settings', jsonb_build_object('partyNames',jsonb_build_array(w.business_name))
    from scope q join public.workspace_settings w using (workspace_id)
), witnesses as materialized (
  select distinct source, key
    from typed cross join lateral app.private_invoice_typed_fields(app.private_invoice_record_facts(doc)) f
   cross join lateral (
    select key from app.private_invoice_party_aliases(f.value) key where f.kind='party'
    union
    select key from app.private_invoice_term_aliases(f.value) key where f.kind in ('party','generic')
  ) a
   where exists (select 1 from sources s where key=any(s.keys))
)
select coalesce(jsonb_agg(jsonb_build_object(
  'workspaceId',s.workspace_id,'termHash',s.term_hash,
  'matchedAliases',array(select distinct key from unnest(s.keys) key where key=any(s.aliases) order by key),
  'otherProjectedKeys',cardinality(array(select distinct key from unnest(s.keys) key
    where not key=any(s.aliases))),
  'typedWitnesses',array(select distinct w.source from witnesses w where w.key=any(s.keys) order by w.source)
) order by s.term_hash), '[]'::jsonb) audit
from sources s;`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sql = whatsappPrivateAliasAuditSQL(JSON.parse(readFileSync(0, 'utf8')));
    const psql = spawn('psql', ['-XqAt','--set','ON_ERROR_STOP=1','--set','VERBOSITY=sqlstate'],
      {stdio:['pipe','inherit','ignore']});
    psql.stdin.on('error', () => {});
    psql.stdin.end(`begin read only; set local statement_timeout = '15s'; ${sql} rollback;\n`);
    await new Promise((resolve, reject) => {
      psql.once('error', reject);
      psql.once('close', code => code === 0 ? resolve() : reject(new Error('Audit transaction failed')));
    });
  } catch {
    process.stderr.write('Alias audit failed. Check the input and read-only database access.\n');
    process.exitCode = 1;
  }
}
