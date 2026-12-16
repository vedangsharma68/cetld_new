"use client";

import Link from "next/link";
import { useState } from "react";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { useInvoices } from "@/client/queries/invoices.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";

export default function OnboardingPage() {
  const workspaces = useWorkspaces();
  const [selected, select] = useState("");
  return (
    <QueryBoundary query={workspaces}>
      {(rows) => {
        const workspace = rows.find(({ id }) => id === selected) ?? rows[0];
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
            <SetupSteps
              workspaceId={workspace.id}
              canReview={workspace.canManageLifecycle}
            />
          </>
        );
      }}
    </QueryBoundary>
  );
}

function SetupSteps({
  workspaceId,
  canReview,
}: {
  workspaceId: string;
  canReview: boolean;
}) {
  const invoices = useInvoices({ workspaceId, page: 1, pageSize: 1 });
  return (
    <QueryBoundary query={invoices}>
      {({ meta }) => {
        const hasInvoice = meta.total > 0;
        const invoiceHref = { pathname: "/invoices", query: { workspaceId } };
        return (
          <div className="onboarding">
            <div className="onboarding-copy">
              <span className="eyebrow">Business setup</span>
              <h1>Ready. Set. Cetld.</h1>
              <p>
                Three steps. Messaging stays off until connected and approved.
              </p>
              <ol className="setup-steps">
                <li className="complete">
                  <span>
                    <LegacyIcon name="check" />
                  </span>
                  <div>
                    <strong>Business secured</strong>
                    <small>Account ready · records private</small>
                  </div>
                </li>
                <li className={hasInvoice ? "complete" : "current"}>
                  <span>{hasInvoice ? <LegacyIcon name="check" /> : "2"}</span>
                  <div>
                    <strong>Add your first invoice</strong>
                    <small>PDF, image or manual entry</small>
                  </div>
                </li>
                <li className="current">
                  <span>3</span>
                  <div>
                    <strong>Review a conversation</strong>
                    <small>Edit &amp; approve before connecting delivery</small>
                  </div>
                </li>
              </ol>
              <div className="row">
                {hasInvoice && canReview ? (
                  <Link
                    className="btn primary"
                    href={{
                      pathname: "/conversations",
                      query: { workspaceId },
                    }}
                  >
                    Review conversation <LegacyIcon name="arrow" />
                  </Link>
                ) : (
                  <Link
                    className="btn primary"
                    href={
                      hasInvoice
                        ? invoiceHref
                        : { ...invoiceHref, hash: "new-invoice" }
                    }
                  >
                    {hasInvoice ? (
                      <>
                        View invoices <LegacyIcon name="arrow" />
                      </>
                    ) : (
                      <>
                        Add invoice <LegacyIcon name="plus" />
                      </>
                    )}
                  </Link>
                )}
                <Link href="/app" className="btn ghost">
                  Back to overview
                </Link>
              </div>
            </div>
            <div className="onboarding-preview">
              <div className="preview-top">
                <span className="pulse-dot" />
                <span>From invoice to follow-up</span>
              </div>
              <div className="preview-step">
                <b>01</b>
                <span>Invoice added</span>
                <LegacyIcon name="check" />
              </div>
              <div className="preview-line" />
              <div className="preview-step">
                <b>02</b>
                <span>Prepare draft</span>
                <LegacyIcon name="chat" />
              </div>
              <div className="preview-line" />
              <div className="preview-step muted-step">
                <b>03</b>
                <span>Review before delivery</span>
                <LegacyIcon name="shield" />
              </div>
            </div>
          </div>
        );
      }}
    </QueryBoundary>
  );
}
