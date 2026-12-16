import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  invoices,
  paymentReversals,
  payments,
  workspaceMembers,
  workspaceSettings,
} from "@/server/db/schema";
import type { InvoiceOverview } from "@/shared/schemas/invoice-overview.schema";

// PostgreSQL aggregates numeric values across the entire scoped ledger. Cast
// money to text before JSON serialization to preserve every cent.
export async function readInvoiceOverview(
  userId: string,
  workspaceId: string,
  executor: Pick<typeof db, "execute"> = db,
) {
  const [row] = await executor.execute<{ overview: InvoiceOverview }>(sql`
    with membership as (
      select m.workspace_id, coalesce(s.default_currency, 'INR') as default_currency,
        coalesce(tz.name, 'Asia/Kolkata') as timezone
      from ${workspaceMembers} m
      left join ${workspaceSettings} s on s.workspace_id = m.workspace_id
      left join pg_catalog.pg_timezone_names tz on tz.name = s.default_timezone
      where m.workspace_id = ${workspaceId} and m.user_id = ${userId}
    ), business as (
      select *, (current_timestamp at time zone timezone)::date as today
      from membership
    ), ledger as (
      select i.id, i.workspace_id, i.currency, i.due_date, i.financial_status,
        i.amount_paid, greatest(i.amount - i.amount_paid, 0) as balance,
        b.today, b.timezone,
        (i.financial_status in ('open', 'partially_paid', 'sent', 'overdue')
          and (i.metadata->>'invoice_direction') is distinct from 'uncertain'
          and i.amount > i.amount_paid) as outstanding
      from ${invoices} i
      join business b on b.workspace_id = i.workspace_id
      where i.deleted_at is null
        and (i.metadata->>'invoice_direction') is distinct from 'payable'
    ), invoice_totals as (
      select currency,
        sum(balance) filter (where outstanding) as outstanding,
        count(*) filter (where outstanding) as outstanding_count,
        sum(balance) filter (where outstanding and due_date < today) as overdue,
        count(*) filter (where outstanding and due_date < today) as overdue_count,
        sum(balance) filter (where financial_status = 'draft') as drafts,
        sum(balance) filter (where outstanding and due_date between today and today + 7) as due_soon,
        sum(amount_paid) as collected
      from ledger
      group by currency
    ), monthly_payments as (
      select i.currency, sum(greatest(p.amount - coalesce(r.amount, 0), 0)) as collected
      from ledger i
      join ${payments} p on p.workspace_id = i.workspace_id and p.invoice_id = i.id
      left join ${paymentReversals} r on r.workspace_id = p.workspace_id
        and r.invoice_id = p.invoice_id and r.payment_id = p.id
      where date_trunc('month', p.paid_at at time zone i.timezone) = date_trunc('month', i.today::timestamp)
      group by i.currency
    ), currencies as (
      select currency from ledger
      union
      select default_currency from business
    )
    select jsonb_build_object(
      'defaultCurrency', b.default_currency, 'timezone', b.timezone,
      'openBalanceCount', (select count(*) from ledger where balance > 0),
      'currencies', (
        select jsonb_agg(jsonb_build_object(
          'currency', c.currency,
          'outstanding', coalesce(t.outstanding, 0)::text,
          'outstandingCount', coalesce(t.outstanding_count, 0),
          'overdue', coalesce(t.overdue, 0)::text,
          'overdueCount', coalesce(t.overdue_count, 0),
          'drafts', coalesce(t.drafts, 0)::text,
          'dueSoon', coalesce(t.due_soon, 0)::text,
          'collected', coalesce(t.collected, 0)::text,
          'collectedThisMonth', coalesce(p.collected, 0)::text
        ) order by c.currency)
        from currencies c
        left join invoice_totals t on t.currency = c.currency
        left join monthly_payments p on p.currency = c.currency
      )
    ) as overview
    from business b
  `);
  return row?.overview ?? null;
}
