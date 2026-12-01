begin;
set local lock_timeout='1s';
set local statement_timeout='5s';

-- Extend the scoped owner-source check used by the offline correction RPC.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.whatsapp_correct_offline_invoice_review(bigint,bigint,uuid,uuid,text,jsonb,text)'::regprocedure);
  v_anchor text := '|issued by (us|me|our business))[.!]?';
  v_replacement text := '|(i|we)[[:space:]]+issued[[:space:]]+this|issued by (us|me|our business))[.!]?';
begin
  if strpos(v_definition,v_replacement)>0 then return; end if;
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Unexpected offline invoice direction check';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end
$migration$;
commit;
