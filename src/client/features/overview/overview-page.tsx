"use client";

import { CollectionsCards } from "@/client/features/overview/collections-cards";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { UpcomingInvoices } from "@/client/features/legacy-ui/upcoming-invoices";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import { useState } from "react";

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
              <CollectionsCards
                workspaceId={workspaceId}
                canUseAssistant={
                  rows.find((row) => row.id === workspaceId)
                    ?.canManageLifecycle === true
                }
              />
              <UpcomingInvoices key={workspaceId} workspaceId={workspaceId} />
            </>
          ) : (
            <p>No business is available for this account.</p>
          );
        }}
      </QueryBoundary>
    </>
  );
}
