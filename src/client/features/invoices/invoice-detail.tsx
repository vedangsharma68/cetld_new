"use client";

import Link from "next/link";
import { Button } from "@/client/components/ui/button";
import { PageHeader } from "@/client/components/common/page-header";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { toUserMessage } from "@/client/lib/errors";
import { useCustomer } from "@/client/queries/customers.queries";
import {
  useDownloadInvoice,
  useInvoice,
} from "@/client/queries/invoices.queries";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import type { Invoice } from "@/shared/schemas/invoices.schema";

const statuses: Record<Invoice["financialStatus"], string> = {
  draft: "Draft",
  open: "Open",
  partially_paid: "Partially paid",
  sent: "Sent",
  overdue: "Overdue",
  paid: "Paid",
  void: "Void",
  cancelled: "Cancelled",
};

function showDate(value: string | null) {
  return value
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(value + "T00:00:00Z"))
    : "Not set";
}

function InvoiceCustomer({ id }: { id: string }) {
  const customer = useCustomer(id);
  return (
    <QueryBoundary query={customer}>
      {(row) => (
        <section className="rounded-xl bg-[#f3f5ef] p-4" aria-label="Customer">
          <Link
            href={`/customers/${row.id}`}
            className="font-semibold underline"
          >
            {row.name}
          </Link>
          {row.email && (
            <p className="break-words text-sm text-[#52675d]">{row.email}</p>
          )}
          {row.phone && <p className="text-sm text-[#52675d]">{row.phone}</p>}
        </section>
      )}
    </QueryBoundary>
  );
}

export function InvoiceDetail({ id }: { id: string }) {
  const invoice = useInvoice(id);
  const download = useDownloadInvoice();
  return (
    <QueryBoundary query={invoice}>
      {(row) => {
        const amount = moneyUnits(row.amount);
        const paid = moneyUnits(row.amountPaid);
        const currency = (value: bigint) =>
          `${row.currency} ${moneyString(value)}`;
        const facts = [
          ["Invoice total", currency(amount)],
          ["Payments recorded", currency(paid)],
          ["Invoice date", showDate(row.issueDate)],
          ["Due date", showDate(row.dueDate)],
        ];
        return (
          <>
            <PageHeader
              title={row.invoiceNumber}
              description="Invoice details"
              action={
                <Link
                  href={{
                    pathname: "/invoices",
                    query: { workspaceId: row.workspaceId },
                  }}
                  className="underline"
                >
                  Invoice ledger
                </Link>
              }
            />
            <article className="cetld-detail-panel max-w-3xl overflow-hidden">
              <div className="flex flex-wrap items-start justify-between gap-4 bg-[#163e32] px-5 py-6 text-white">
                <div className="min-w-0">
                  <p className="text-sm text-[#dceade]">
                    {row.financialStatus === "draft"
                      ? "Unissued draft balance"
                      : "Balance remaining"}
                  </p>
                  <p className="mt-2 break-words text-3xl font-semibold tabular-nums">
                    {currency(amount - paid)}
                  </p>
                </div>
                <span className="rounded-full bg-white/15 px-3 py-1 text-sm">
                  {statuses[row.financialStatus]}
                </span>
              </div>
              <div className="grid gap-6 p-5">
                {row.customerId && <InvoiceCustomer id={row.customerId} />}
                <dl className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2">
                  {facts.map(([label, value]) => (
                    <div
                      key={label}
                      className="min-w-0 rounded-lg border border-[#dce4dc] p-3"
                    >
                      <dt className="text-sm text-[#52675d]">{label}</dt>
                      <dd className="mt-1 break-words font-medium tabular-nums">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                {row.notes && (
                  <section>
                    <h2 className="font-semibold">Notes</h2>
                    <p className="mt-1 whitespace-pre-wrap break-words">
                      {row.notes}
                    </p>
                  </section>
                )}
                <section
                  className="border-t border-[#dce4dc] pt-4"
                  aria-label="Original attachment"
                >
                  <h2 className="mb-2 font-semibold">Original attachment</h2>
                  {row.status === "uploaded" ? (
                    <>
                      {row.originalFileName && (
                        <p className="mb-3 break-words text-sm">
                          {row.originalFileName}
                        </p>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={download.isPending}
                        onClick={async () => {
                          try {
                            const signed = await download.mutateAsync(row.id);
                            window.open(
                              signed.url,
                              "_blank",
                              "noopener,noreferrer",
                            );
                          } catch {
                            // The mutation error is displayed below.
                          }
                        }}
                      >
                        Download original
                      </Button>
                    </>
                  ) : (
                    <p className="text-sm text-[#52675d]">
                      No original attachment has been uploaded.
                    </p>
                  )}
                  {download.error && (
                    <p role="alert" className="mt-2 text-sm text-red-700">
                      {toUserMessage(download.error)}
                    </p>
                  )}
                </section>
              </div>
            </article>
          </>
        );
      }}
    </QueryBoundary>
  );
}
