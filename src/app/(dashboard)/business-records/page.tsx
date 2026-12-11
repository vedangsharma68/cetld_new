"use client";

import Link from "next/link";
import { useState } from "react";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { BusinessRecords } from "@/client/features/settings/business-records";
import { useWorkspaces } from "@/client/queries/workspaces.queries";

export default function BusinessRecordsPage() {
  const workspaces = useWorkspaces();
  const [selected, select] = useState("");
  return (
    <>
      <div className="page-intro">
        <div>
          <h1>Business records</h1>
          <p>Suppliers, projects &amp; more · managed in WhatsApp.</p>
        </div>
        <Link className="btn" href="/customers">
          <LegacyIcon name="records" /> Customers
        </Link>
      </div>
      <QueryBoundary query={workspaces}>
        {(rows) => {
          const workspace = rows.find(({ id }) => id === selected) ?? rows[0];
          if (!workspace)
            return <p>No business is available for this account.</p>;
          return (
            <>
              {rows.length > 1 && (
                <label className="field">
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
              <div className="business-records-grid">
                {workspace.canReadBusinessRecords ? (
                  <BusinessRecords
                    key={workspace.id}
                    workspaceId={workspace.id}
                  />
                ) : (
                  <p>Business records are unavailable for your role.</p>
                )}
              </div>
            </>
          );
        }}
      </QueryBoundary>
    </>
  );
}
