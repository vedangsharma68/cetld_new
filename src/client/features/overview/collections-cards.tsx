"use client";

import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { legacyAggregateMoney as money } from "@/client/features/legacy-ui/legacy-money";
import { UpcomingInvoices } from "@/client/features/legacy-ui/upcoming-invoices";
import Link from "next/link";
import { OverviewActivity } from "./overview-activity";
import { OverviewAssistant } from "./overview-assistant";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { useInvoiceOverview } from "@/client/queries/invoices.queries";
import { useProfile } from "@/client/queries/profile.queries";
import "@/client/features/legacy-ui/legacy-ui.css";

const pulseMetrics = [
  ["Issued outstanding", "outstanding"],
  ["Issued overdue", "overdue"],
  ["Due in next 7 days", "dueSoon"],
  ["Collected this month", "collectedThisMonth"],
] as const;

export function CollectionsCards({
  workspaceId,
  canUseAssistant,
}: {
  workspaceId: string;
  canUseAssistant: boolean;
}) {
  const overview = useInvoiceOverview(workspaceId);
  const profile = useProfile();

  return (
    <QueryBoundary query={overview}>
      {({ defaultCurrency, timezone, currencies, openBalanceCount }) => {
        const base = currencies.find(
          ({ currency }) => currency === defaultCurrency,
        );
        if (!base)
          return <p role="alert">Collections totals are unavailable.</p>;

        const now = new Date();
        const date = new Intl.DateTimeFormat("en-IN", {
          timeZone: timezone,
          weekday: "long",
          day: "numeric",
          month: "long",
        }).format(now);
        const hour = Number(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: timezone,
            hour: "numeric",
            hourCycle: "h23",
          }).format(now),
        );
        const greeting =
          hour < 12
            ? "Good morning"
            : hour < 17
              ? "Good afternoon"
              : "Good evening";
        const name = profile.data?.fullName?.split(/\s+/)[0];

        return (
          <div>
            <div className="page-intro">
              <div>
                <p className="eyebrow">{date}</p>
                <h1>
                  {greeting}
                  {name ? `, ${name}` : ""}.
                </h1>
                <p>Your collections at a glance.</p>
              </div>
              <Link
                href={{
                  pathname: "/invoices",
                  query: { workspaceId },
                  hash: "new-invoice",
                }}
                className="btn primary"
              >
                <LegacyIcon name="plus" /> New invoice
              </Link>
            </div>
            <div className="stats">
              <article className="stat dark">
                <div className="stat-top">
                  Issued outstanding
                  <LegacyIcon name="wallet" />
                </div>
                <strong className="metric-value">
                  {money(base.outstanding, defaultCurrency)}
                </strong>
                <small>
                  {base.outstandingCount} {defaultCurrency} issued{" "}
                  {base.outstandingCount === 1 ? "invoice" : "invoices"}
                </small>{" "}
                <small>
                  plus {money(base.drafts, defaultCurrency)} in unissued drafts
                  (not yet receivable)
                </small>
                <div className="mini-bars" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
              </article>
              <article className="stat">
                <div className="stat-top">
                  Issued overdue
                  <LegacyIcon name="clock" />
                </div>
                <strong className="metric-value">
                  {money(base.overdue, defaultCurrency)}
                </strong>
                <small>
                  {base.overdueCount} {defaultCurrency}{" "}
                  {base.overdueCount === 1 ? "invoice needs" : "invoices need"}{" "}
                  attention
                </small>
              </article>
              <article className="stat">
                <div className="stat-top">
                  Collected
                  <LegacyIcon name="check" />
                </div>
                <strong className="metric-value">
                  {money(base.collected, defaultCurrency)}
                </strong>
                <small>Recorded to date</small>
              </article>
            </div>
            <p className="currency-caption">
              Top cards show {defaultCurrency} only. Other currencies appear in
              Collections Pulse.
            </p>
            <OverviewAssistant
              workspaceId={workspaceId}
              canUseAssistant={canUseAssistant}
            />
            <div className="insight-grid">
              <section
                className="panel collections-pulse is-updating"
                aria-labelledby="collections-pulse"
              >
                <div className="panel-head">
                  <div>
                    <h2 id="collections-pulse">Collections Pulse</h2>
                    <p>Recorded business data</p>
                  </div>
                  <span className="live-label">
                    <i /> Live
                  </span>
                </div>
                <div className="pulse-metrics">
                  {pulseMetrics.map(([label, key]) => (
                    <article
                      key={key}
                      className={`pulse-metric ${key === "outstanding" ? "is-primary" : ""}`}
                    >
                      <span className="pulse-label">{label}</span>
                      <div className="pulse-values">
                        {currencies.map((row) => (
                          <div key={row.currency}>
                            <strong
                              className="pulse-amount"
                              aria-label={`${row.currency} ${row[key]}`}
                            >
                              {money(row[key], row.currency)}
                            </strong>
                            {key === "outstanding" && (
                              <small>
                                plus {money(row.drafts, row.currency)} in
                                unissued drafts
                              </small>
                            )}
                          </div>
                        ))}
                      </div>
                    </article>
                  ))}
                  <p className="pulse-currency-note">
                    Currencies are shown separately. No FX conversion is
                    applied. Unissued drafts are not yet receivable.
                  </p>
                </div>
              </section>
              <OverviewActivity workspaceId={workspaceId} timezone={timezone} />
            </div>
            <div className="dashboard-grid">
              <UpcomingInvoices key={workspaceId} workspaceId={workspaceId} />
              <aside className="dashboard-aside">
                <div className="stack">
                  <section className="attention">
                    <div className="row between">
                      <div className="eyebrow">Agent status</div>
                      <span
                        className="pulse-dot"
                        aria-label="Delivery paused"
                      />
                    </div>
                    <h2>
                      {openBalanceCount}{" "}
                      {openBalanceCount === 1 ? "invoice" : "invoices"} in view
                    </h2>
                    <p>
                      {openBalanceCount
                        ? "Review drafts before delivery."
                        : "Add an invoice to start."}
                    </p>
                    <Link
                      href={{
                        pathname: "/conversations",
                        query: { workspaceId },
                      }}
                      className="btn small primary"
                    >
                      Review conversations <LegacyIcon name="arrow" />
                    </Link>
                  </section>
                  <section className="panel quiet-control">
                    <div className="panel-body">
                      <span className="control-icon">
                        <LegacyIcon name="shield" />
                      </span>
                      <div>
                        <h3>Delivery control</h3>
                        <p className="muted">Customer delivery is paused.</p>
                      </div>
                    </div>
                  </section>
                </div>
              </aside>
            </div>
          </div>
        );
      }}
    </QueryBoundary>
  );
}
