"use client";

import Link from "next/link";
import { useState } from "react";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { LegacyIntro } from "@/client/features/legacy-ui/legacy-intro";
import { legacyMoney } from "@/client/features/legacy-ui/legacy-money";
import { usePaymentsHistory } from "@/client/queries/history.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";

export default function PaymentsPage() {
  const workspaces = useWorkspaces();
  const [selected, select] = useState("");
  return (
    <>
      <LegacyIntro
        title="Payments"
        description="Record received payments · Cetld does not move money."
      />
      <QueryBoundary query={workspaces}>
        {(rows) => {
          const workspace = rows.find((row) => row.id === selected) ?? rows[0];
          if (!workspace)
            return <p>No business is available for this account.</p>;
          return (
            <>
              {rows.length > 1 && (
                <label className="field mb-4">
                  Business
                  <select
                    value={workspace.id}
                    onChange={(event) => select(event.target.value)}
                  >
                    {rows.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <PaymentHistory workspaceId={workspace.id} />
            </>
          );
        }}
      </QueryBoundary>
    </>
  );
}

function PaymentHistory({ workspaceId }: { workspaceId: string }) {
  const query = usePaymentsHistory(workspaceId);
  const invoiceHref = { pathname: "/invoices", query: { workspaceId } };
  return (
    <section className="panel" aria-labelledby="payment-history-heading">
      <div className="panel-head">
        <h2 className="icon-heading" id="payment-history-heading">
          <LegacyIcon name="wallet" />
          Payment history
        </h2>
        <Link href={invoiceHref} className="btn small">
          Find an invoice <LegacyIcon name="arrow" />
        </Link>
      </div>
      <QueryBoundary query={query}>
        {({ pages }) => {
          const entries = pages.flatMap((page) => page.entries);
          if (!entries.length)
            return (
              <div className="empty">
                <LegacyIcon name="wallet" />
                <h3>No payments yet</h3>
                <p>Invoice → Record payment when money arrives.</p>
                <Link href={invoiceHref} className="btn primary">
                  View invoices
                </Link>
              </div>
            );
          return (
            <>
              <div
                className="table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Scrollable table"
              >
                <table className="responsive-table payment-table">
                  <caption className="sr-only">Payment history</caption>
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Recorded</th>
                      <th>Reference</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr key={entry.id}>
                        <td data-label="Invoice">
                          {entry.customerName ?? "Invoice"}
                          {entry.invoiceNumber && (
                            <small>{entry.invoiceNumber}</small>
                          )}
                        </td>
                        <td data-label="Recorded">
                          <time dateTime={entry.occurredAt}>
                            {new Date(entry.occurredAt).toLocaleDateString(
                              "en-IN",
                            )}
                          </time>
                        </td>
                        <td data-label="Reference">
                          {entry.reference || "None"}
                          {entry.reversedAt && (
                            <small>
                              Reversed{" "}
                              {new Date(entry.reversedAt).toLocaleDateString(
                                "en-IN",
                              )}
                              . Original receipt retained; no refund.
                            </small>
                          )}
                        </td>
                        <td data-label="Amount" className="num">
                          {legacyMoney(entry.amount, entry.currency)}
                          {entry.reversedAt && (
                            <small>
                              Net {legacyMoney(entry.netAmount, entry.currency)}
                            </small>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {query.hasNextPage && (
                <div className="panel-foot">
                  <button
                    type="button"
                    className="btn small"
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    Load older payments
                  </button>
                </div>
              )}
            </>
          );
        }}
      </QueryBoundary>
    </section>
  );
}
