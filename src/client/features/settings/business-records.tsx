"use client";
import { useState } from "react";
import { useBusinessRecords } from "@/client/queries/business-records.queries";
import { QueryBoundary } from "@/client/components/common/query-boundary";
export function BusinessRecords({ workspaceId }: { workspaceId: string }) {
  const [includeDeleted, setIncludeDeleted] = useState(false),
    query = useBusinessRecords(workspaceId, includeDeleted);
  return (
    <section
      className="panel business-records-panel"
      aria-labelledby="business-records-title"
    >
      <div className="panel-head">
        <div>
          <h2 id="business-records-title">Business records</h2>
          <p>Owner-only records and deleted history.</p>
        </div>
      </div>
      <div className="panel-body space-y-4">
        <label className="setting-row">
          <span>Include deleted history</span>
          <input
            type="checkbox"
            checked={includeDeleted}
            onChange={(e) => setIncludeDeleted(e.target.checked)}
          />
        </label>
        <QueryBoundary query={query}>
          {(view) =>
            view.pages.some((p) => p.records.length) ? (
              <>
                <ul className="space-y-4">
                  {view.pages
                    .flatMap((p) => p.records)
                    .map((record) => (
                      <li
                        key={record.id}
                        className="business-record-item space-y-2"
                      >
                        <div className="break-words font-medium">
                          {record.name}
                        </div>
                        <p className="break-words text-sm muted">
                          {record.recordType}
                          {record.deletedAt ? " · Deleted" : ""}
                        </p>
                        {Object.keys(record.customFields).length > 0 && (
                          <dl className="space-y-2">
                            {Object.entries(record.customFields).map(
                              ([key, value]) => (
                                <div key={key}>
                                  <dt className="break-words text-sm muted">
                                    {key}
                                  </dt>
                                  <dd className="whitespace-pre-wrap break-words">
                                    {value === null
                                      ? "Not set"
                                      : typeof value === "object"
                                        ? JSON.stringify(value)
                                        : String(value)}
                                  </dd>
                                </div>
                              ),
                            )}
                          </dl>
                        )}
                      </li>
                    ))}
                </ul>
                {query.hasNextPage && (
                  <button
                    className="btn ghost"
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    {query.isFetchingNextPage
                      ? "Loading records..."
                      : "Load more records"}
                  </button>
                )}
                {query.isFetchNextPageError && (
                  <p role="alert">Could not load more records. Try again.</p>
                )}
                <p className="text-sm muted">
                  Showing{query.hasNextPage ? " part of" : " all matching"}{" "}
                  records. Ordered by record ID.
                </p>
              </>
            ) : (
              <p>No {includeDeleted ? "saved" : "active"} business records.</p>
            )
          }
        </QueryBoundary>
      </div>
    </section>
  );
}
