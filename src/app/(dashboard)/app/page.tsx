"use client";

import Link from "next/link";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { useInvoices } from "@/client/queries/invoices.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import { useState } from "react";

function RecentInvoices({ workspaceId }: { workspaceId: string }) {
  const invoices = useInvoices({ workspaceId, page: 1, pageSize: 5 });
  return (
    <QueryBoundary query={invoices}>
      {({ data }) =>
        data.length ? (
          <ul className="divide-y divide-[#dce4dc]">
            {data.map((invoice) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-4"
                key={invoice.id}
              >
                <span className="font-medium">{invoice.invoiceNumber}</span>
                <span className="tabular-nums">
                  {invoice.currency} {invoice.amount}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-6 text-sm text-[#52675d]">No invoices yet.</p>
        )
      }
    </QueryBoundary>
  );
}

export default function OverviewPage() {
  const businesses = useWorkspaces();
  const [selectedBusiness, selectBusiness] = useState("");
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Overview</h1>
          <p className="mt-2 text-sm text-[#52675d]">
            Your collections at a glance.
          </p>
        </div>
        <Link
          href="/invoices"
          className="rounded-lg bg-[#163e32] px-4 py-2 text-sm font-medium text-white"
        >
          Invoice ledger
        </Link>
      </div>
      <QueryBoundary query={businesses}>
        {(rows) => {
          const workspaceId =
            rows.find(({ id }) => id === selectedBusiness)?.id ?? rows[0]?.id;
          return workspaceId ? (
            <>
              {rows.length > 1 && (
                <label className="mb-4 flex items-center gap-3 text-sm">
                  Business
                  <select
                    className="rounded border border-[#dce4dc] bg-white p-2"
                    value={workspaceId}
                    onChange={(event) => selectBusiness(event.target.value)}
                  >
                    {rows.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <section
                className="rounded-2xl border border-[#dce4dc] bg-white"
                aria-labelledby="recent-invoices"
              >
                <h2
                  className="border-b border-[#dce4dc] px-5 py-4 font-semibold"
                  id="recent-invoices"
                >
                  Recent invoices
                </h2>
                <RecentInvoices workspaceId={workspaceId} />
              </section>
            </>
          ) : (
            <p>No business is available for this account.</p>
          );
        }}
      </QueryBoundary>
    </>
  );
}
