import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  customers,
  invoices,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
  whatsappReminderApprovals,
  workspaceMembers,
  workspaces,
} from "@/server/db/schema";
import type { ConversationEntry } from "@/shared/schemas/conversations.schema";

type Entry = ConversationEntry & { frame: string | null };

export async function readOwnedConversations(
  userId: string,
  workspaceId: string,
  offset: number,
  limit: number,
) {
  const [row] = await db.execute<{ entries: Entry[] }>(sql`
    with owned as (
      select w.id from ${workspaces} w
      join ${workspaceMembers} m on m.workspace_id = w.id
        and m.user_id = ${userId} and m.role = 'owner'
      where w.id = ${workspaceId} and w.owner_id = ${userId}
    ), recipients as (
      select r.id, r.account_id, r.workspace_id, r.phone,
        case when r.owner_id is not null then 'You · Business owner'
             else coalesce(c.name, r.phone) end as name
      from ${whatsappRecipients} r
      join owned o on o.id = r.workspace_id
      left join ${customers} c on c.id = r.customer_id and c.workspace_id = r.workspace_id
    ), activity as (
      select e.id, r.id as "recipientId", null::uuid as "invoiceId", r.name, r.phone, e.received_at as "occurredAt",
        'inbound' as direction, 'message' as kind, e.state as status,
        case when e.payload->>'message_type' = 'text' then left(e.payload->>'message_text', 4096)
             when e.payload->>'message_type' = 'image' then 'Image received'
             when e.payload->>'message_type' = 'document' then 'Document received'
             else 'Reply received' end as body,
        null::text as frame
      from ${whatsappEvents} e
      join recipients r on r.id = e.recipient_id and r.account_id = e.account_id and r.workspace_id = e.workspace_id
      where e.kind = 'message'
      union all
      select d.id, r.id as "recipientId",
        case when d.kind = 'reminder' and i.deleted_at is null then i.id end as "invoiceId",
        r.name, r.phone,
        coalesce(d.accepted_at, d.available_at) as "occurredAt",
        'outbound', d.kind, d.state,
        case when i.deleted_at is null then left(a.body, 4096) end as body,
        case when d.kind = 'reply' and i.deleted_at is null then d.frame end as frame
      from ${whatsappDeliveries} d
      join recipients r on r.id = d.recipient_id and r.account_id = d.account_id and r.workspace_id = d.workspace_id
      left join ${whatsappReminderApprovals} a on a.id = d.reminder_approval_id
        and a.account_id = d.account_id and a.workspace_id = d.workspace_id
        and a.recipient_id = d.recipient_id and a.invoice_id = d.invoice_id
      left join ${invoices} i on i.workspace_id = d.workspace_id and i.id = d.invoice_id
      union all
      select a.id, r.id, i.id, r.name, r.phone, a.approved_at,
        'outbound', 'reminder',
        case when i.followup_state = 'scheduled' then a.state else 'blocked' end,
        left(a.body, 4096), null::text
      from ${whatsappReminderApprovals} a
      join recipients r on r.id = a.recipient_id and r.account_id = a.account_id and r.workspace_id = a.workspace_id
      join ${invoices} i on i.workspace_id = a.workspace_id and i.id = a.invoice_id
      where i.deleted_at is null and not exists (
        select 1 from ${whatsappDeliveries} d
        where d.workspace_id = a.workspace_id and d.reminder_approval_id = a.id
      )
    ), page as (
      select * from activity order by "occurredAt" desc, id desc, direction desc
      limit ${limit} offset ${offset}
    )
    select coalesce((
      select jsonb_agg(page order by "occurredAt" desc, id desc, direction desc) from page
    ), '[]'::jsonb) as entries from owned
  `);
  return row?.entries ?? null;
}
