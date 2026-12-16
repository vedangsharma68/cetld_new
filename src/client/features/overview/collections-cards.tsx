"use client";

import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import Link from "next/link";
import { OverviewActivity } from "./overview-activity";
import { OverviewAssistant } from "./overview-assistant";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { useInvoiceOverview } from "@/client/queries/invoices.queries";
import { useProfile } from "@/client/queries/profile.queries";
import "@/client/features/legacy-ui/legacy-ui.css";

function money(amount: string, currency: string) {
  const [whole, fraction = ""] = amount.split(".");
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
    .formatToParts(BigInt(whole!))
    .map((part) =>
      part.type === "fraction" ? fraction.padEnd(2, "0") : part.value,
    )
    .join("");
}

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
      {({ defaultCurrency, timezone, currencies }) => {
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
                <strong>{money(base.outstanding, defaultCurrency)}</strong>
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
                <strong>{money(base.overdue, defaultCurrency)}</strong>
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
                <strong>{money(base.collected, defaultCurrency)}</strong>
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
          </div>
        );
      }}
    </QueryBoundary>
  );
}
