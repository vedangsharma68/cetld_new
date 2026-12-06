"use client";

import { CollectionsCards } from "@/client/features/overview/collections-cards";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { useInvoices } from "@/client/queries/invoices.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import { useState } from "react";
import Link from "next/link";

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
                <Link
                  className="font-medium underline underline-offset-4"
                  href={`/invoices/${invoice.id}`}
                >
                  {invoice.invoiceNumber}
                </Link>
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
              <CollectionsCards workspaceId={workspaceId} />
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
