"use client";

import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { legacyMoney } from "@/client/features/legacy-ui/legacy-money";
import { useActivityHistory } from "@/client/queries/history.queries";

const eventLabels = {
  invoice_added: ["Invoice added", "invoice"],
  payment_recorded: ["Payment recorded", "check"],
  payment_reversed: ["Payment reversed (audit retained)", "check"],
  reminder_approved: ["Reminder approved", "chat"],
} as const;

export function OverviewActivity({
  workspaceId,
  timezone,
}: {
  workspaceId: string;
  timezone: string;
}) {
  const query = useActivityHistory(workspaceId);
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
          onClick={() => void query.refetch()}
        >
          <LegacyIcon name="refresh" />
        </button>
      </div>
      <div className="panel-body activity">
        <QueryBoundary query={query}>
          {({ pages }) => {
            const entries = pages.flatMap((page) => page.entries);
            return entries.length ? (
              <>
                {entries.map((entry, index) => {
                  const [label, icon] = eventLabels[entry.kind];
                  const copy =
                    entry.amount && entry.currency
                      ? legacyMoney(entry.amount, entry.currency)
                      : entry.invoiceNumber;
                  return (
                    <div
                      className={`activity-item activity-delay-${index}`}
                      key={entry.kind + entry.id}
                    >
                      <span className="event-icon">
                        <LegacyIcon name={icon} />
                      </span>
                      <div>
                        <p>
                          <strong>{label}</strong>
                          {copy && <> · {copy}</>}
                        </p>
                        <small>
                          {entry.customerName ?? "Unlinked invoice"} ·{" "}
                          <time dateTime={entry.occurredAt}>
                            {date.format(new Date(entry.occurredAt))}
                          </time>
                        </small>
                      </div>
                    </div>
                  );
                })}
                {query.hasNextPage && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    Load older activity
                  </button>
                )}
              </>
            ) : (
              <p className="muted">
                Activity will appear as invoices move forward.
              </p>
            );
          }}
        </QueryBoundary>
      </div>
    </section>
  );
}
