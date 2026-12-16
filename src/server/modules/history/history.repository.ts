import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  customers,
  invoices,
  paymentReversals,
  payments,
  whatsappReminderApprovals,
  workspaceMembers,
  workspaces,
} from "@/server/db/schema";
import type {
  ActivityEntry,
  HistoryFilters,
  PaymentEntry,
} from "@/shared/schemas/history.schema";

function workspaceScope(userId: string, workspaceId: string) {
  return sql`
    select w.id, w.owner_id = ${userId} and m.role = 'owner' as owns
    from ${workspaces} w
    join ${workspaceMembers} m on m.workspace_id = w.id and m.user_id = ${userId}
    where w.id = ${workspaceId}
  `;
}

function pageBefore(before: HistoryFilters["before"]) {
  return before
    ? sql`where (recorded_at, kind, id) < (${before.at}::timestamptz, ${before.kind}::text, ${before.id}::uuid)`
    : sql``;
}

// Retain receipts for archived invoices while omitting their identifying labels.
function paymentRows() {
  return sql`
    select p.id, p.created_at as recorded_at, 'payment_recorded'::text as kind,
      case when i.deleted_at is null then i.invoice_number end as invoice_number,
      c.name as customer_name, i.currency, p.amount, p.reference,
      r.id as reversal_id, r.recorded_at as reversed_at, r.amount as reversed_amount
    from scope s
    join ${payments} p on p.workspace_id = s.id
    join ${invoices} i on i.workspace_id = p.workspace_id and i.id = p.invoice_id
    left join ${customers} c on c.workspace_id = i.workspace_id
      and c.id = i.customer_id and i.deleted_at is null
    left join ${paymentReversals} r on r.workspace_id = p.workspace_id
      and r.invoice_id = p.invoice_id and r.payment_id = p.id
  `;
}

// Retain Postgres microseconds for cursor comparisons. JavaScript Date rounds
// timestamps to milliseconds, which can lose entries at a page boundary.
function timestamp(column: "recorded_at" | "reversed_at") {
  return sql`to_char(${sql.identifier(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export async function readPaymentHistory(
  userId: string,
  filters: HistoryFilters,
) {
  const [row] = await db.execute<{ entries: PaymentEntry[] }>(sql`
    with scope as (${workspaceScope(userId, filters.workspaceId)}),
    history as (${paymentRows()}),
    page as (
      select id, ${timestamp("recorded_at")} as "occurredAt",
        invoice_number as "invoiceNumber", customer_name as "customerName", currency,
        amount::text as amount, reference, ${timestamp("reversed_at")} as "reversedAt",
        (amount - coalesce(reversed_amount, 0))::text as "netAmount",
        recorded_at
      from history ${pageBefore(filters.before)}
      order by recorded_at desc, id desc limit ${filters.pageSize + 1}
    )
    select coalesce((
      select jsonb_agg(to_jsonb(page) - 'recorded_at' order by recorded_at desc, id desc)
      from page
    ), '[]'::jsonb) as entries from scope
  `);
  return row?.entries ?? null;
}

export async function readWorkspaceActivity(
  userId: string,
  filters: HistoryFilters,
) {
  const [row] = await db.execute<{ entries: ActivityEntry[] }>(sql`
    with scope as (${workspaceScope(userId, filters.workspaceId)}),
    receipts as (${paymentRows()}),
    invoices_in_view as (
      select i.id, i.created_at, i.invoice_number, c.name as customer_name, i.currency
      from scope s
      join ${invoices} i on i.workspace_id = s.id and i.deleted_at is null
      left join ${customers} c on c.workspace_id = i.workspace_id and c.id = i.customer_id
    ),
    history as (
      select id, created_at as recorded_at, 'invoice_added'::text as kind,
        invoice_number, customer_name, null::text as currency, null::numeric as amount
      from invoices_in_view
      union all
      select id, recorded_at, kind, invoice_number, customer_name, currency, amount from receipts
      union all
      select reversal_id, reversed_at, 'payment_reversed', invoice_number, customer_name,
        currency, reversed_amount from receipts where reversal_id is not null
      union all
      select a.id, a.approved_at, 'reminder_approved', i.invoice_number, i.customer_name, null, null
      from scope s
      join ${whatsappReminderApprovals} a on a.workspace_id = s.id and a.owner_id = ${userId}
      join invoices_in_view i on i.id = a.invoice_id
      where s.owns
    ),
    page as (
      select id, kind, ${timestamp("recorded_at")} as "occurredAt",
        invoice_number as "invoiceNumber", customer_name as "customerName",
        currency, amount::text as amount, recorded_at
      from history ${pageBefore(filters.before)}
      order by recorded_at desc, kind desc, id desc limit ${filters.pageSize + 1}
    )
    select coalesce((
      select jsonb_agg(to_jsonb(page) - 'recorded_at' order by recorded_at desc, kind desc, id desc)
      from page
    ), '[]'::jsonb) as entries from scope
  `);
  return row?.entries ?? null;
}
