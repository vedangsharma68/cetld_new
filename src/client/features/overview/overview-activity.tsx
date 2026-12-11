"use client";

import { useQueryClient } from "@tanstack/react-query";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { useInvoices } from "@/client/queries/invoices.queries";
import { qk } from "@/client/queries/query-keys";

export function OverviewActivity({
  workspaceId,
  timezone,
}: {
  workspaceId: string;
  timezone: string;
}) {
  const query = useInvoices({ workspaceId, page: 1, pageSize: 4 });
  const cache = useQueryClient();
  const date = new Intl.DateTimeFormat("en-IN", {
    timeZone: timezone,
    day: "numeric",
    month: "short",
  });
  return (
    <section
      className="panel activity-panel"
      aria-labelledby="overview-activity-title"
    >
      <div className="panel-head">
        <div>
          <h2 id="overview-activity-title">Activity</h2>
          <p>Recent updates</p>
        </div>
        <button
          type="button"
          className="btn ghost square"
          aria-label="Refresh activity"
          onClick={() =>
            void cache.invalidateQueries({ queryKey: qk.invoices.all })
          }
        >
          <LegacyIcon name="refresh" />
        </button>
      </div>
      <div className="panel-body activity">
        <QueryBoundary query={query}>
          {({ data }) =>
            data.length ? (
              data.map((invoice, index) => (
                <div
                  className={`activity-item activity-delay-${index}`}
                  key={invoice.id}
                >
                  <span className="event-icon">
                    <LegacyIcon name="invoice" />
                  </span>
                  <div>
                    <p>
                      <strong>Invoice added</strong> · {invoice.invoiceNumber}
                    </p>
                    <small>
                      {invoice.customerName ?? "Unlinked invoice"} ·{" "}
                      <time dateTime={invoice.createdAt}>
                        {date.format(new Date(invoice.createdAt))}
                      </time>
                    </small>
                  </div>
                </div>
              ))
            ) : (
              <p className="muted">
                Activity will appear as invoices move forward.
              </p>
            )
          }
        </QueryBoundary>
      </div>
    </section>
  );
}
