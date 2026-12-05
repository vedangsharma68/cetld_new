"use client";

import { Check, Clock3, Wallet } from "lucide-react";
import Link from "next/link";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { useInvoiceOverview } from "@/client/queries/invoices.queries";
import { useProfile } from "@/client/queries/profile.queries";
import "./collections-cards.css";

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

export function CollectionsCards({ workspaceId }: { workspaceId: string }) {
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
          <>
            <div className="cetld-collections-intro">
              <div>
                <p className="cetld-collections-date">{date}</p>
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
                className="cetld-primary-action"
              >
                New invoice
              </Link>
            </div>
            <div className="cetld-collections-stats">
              <article className="cetld-collections-stat cetld-collections-stat-primary">
                <div>
                  <span>Issued outstanding</span>
                  <Wallet size={19} aria-hidden="true" />
                </div>
                <strong>{money(base.outstanding, defaultCurrency)}</strong>
                <small>
                  {base.outstandingCount} {defaultCurrency} issued{" "}
                  {base.outstandingCount === 1 ? "invoice" : "invoices"}
                </small>
                <small>
                  plus {money(base.drafts, defaultCurrency)} in unissued drafts
                  (not yet receivable)
                </small>
              </article>
              <article className="cetld-collections-stat">
                <div>
                  <span>Issued overdue</span>
                  <Clock3 size={19} aria-hidden="true" />
                </div>
                <strong>{money(base.overdue, defaultCurrency)}</strong>
                <small>
                  {base.overdueCount} {defaultCurrency}{" "}
                  {base.overdueCount === 1 ? "invoice needs" : "invoices need"}{" "}
                  attention
                </small>
              </article>
              <article className="cetld-collections-stat">
                <div>
                  <span>Collected</span>
                  <Check size={19} aria-hidden="true" />
                </div>
                <strong>{money(base.collected, defaultCurrency)}</strong>
                <small>Recorded to date</small>
              </article>
            </div>
            <p className="cetld-currency-caption">
              Top cards show {defaultCurrency} only. Other currencies appear in
              Collections Pulse.
            </p>
            <section
              className="cetld-collections-pulse"
              aria-labelledby="collections-pulse"
            >
              <header>
                <h2 id="collections-pulse">Collections Pulse</h2>
                <p>Recorded business data</p>
              </header>
              <div className="cetld-pulse-metrics">
                {pulseMetrics.map(([label, key]) => (
                  <article key={key}>
                    <h3>{label}</h3>
                    {currencies.map((row) => (
                      <div key={row.currency}>
                        <strong aria-label={`${row.currency} ${row[key]}`}>
                          {money(row[key], row.currency)}
                        </strong>
                        {key === "outstanding" && (
                          <small>
                            plus {money(row.drafts, row.currency)} in unissued
                            drafts
                          </small>
                        )}
                      </div>
                    ))}
                  </article>
                ))}
              </div>
              <p className="cetld-currency-caption">
                Currencies are shown separately. Unissued drafts are not yet
                receivable.
              </p>
            </section>
          </>
        );
      }}
    </QueryBoundary>
  );
}
