begin;

-- Preserve the live owner-assistant cutoff on both transition images.
-- whatsapp_conversation_turns continues to use its original trigger.
create function app.retain_private_owner_chat_origin_terms() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 turn public.owner_assistant_turns%rowtype;
begin
 foreach turn in array array[
  case when tg_op<>'INSERT' then old end,
  case when tg_op<>'DELETE' then new end
 ] loop
  if turn.id is null then continue;end if;
  if turn.role='assistant' and length(turn.content)>1000 then continue;end if;

  -- Server-rendered reviews have already retained their typed pending action
  -- in the same workspace. Do not interpret the surrounding UI as business
  -- facts. Authenticated clients can supply pending_action to the history RPC,
  -- so that marker by itself is not proof of a server-rendered turn.
  if turn.role='assistant' and turn.channel='whatsapp'
   and auth.role()='service_role'
   and turn.pending_action='{"renderedOfflineInvoiceReview":true}'::jsonb
   and starts_with(turn.content,E'[cetld:offline-intake]\nLocal invoice review. Check every value against the original:\n')
  then continue;end if;
  perform app.retain_private_origin_terms(turn.workspace_id,turn.content);
 end loop;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
revoke all on function app.retain_private_owner_chat_origin_terms() from public,anon,authenticated,service_role;

drop trigger if exists retain_private_owner_origin on public.owner_assistant_turns;
create trigger retain_private_owner_origin
 after insert or update of content or delete on public.owner_assistant_turns
 for each row execute function app.retain_private_owner_chat_origin_terms();

commit;
