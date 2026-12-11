"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { invoicesApi } from "@/client/api/invoices.api";
import { useInvoices } from "@/client/queries/invoices.queries";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import type {
  InvoiceFilters,
  ListedInvoice,
} from "@/shared/schemas/invoices.schema";
import { LegacyIcon } from "./legacy-icon";
import "./legacy-ui.css";

// The panel, filter, responsive table and empty-state structure come from
// invoicePanel and tableContent in the deployed legacy app.js.
const statuses = [
  ["all", "All"],
  ["open", "Open"],
  ["overdue", "Overdue"],
  ["due-today", "Due today"],
] as const;

const amount = (value: string, currency: string) => {
  const [whole, fraction = ""] = value.split(".");
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: fraction && Number(fraction) ? 2 : 0,
    maximumFractionDigits: 2,
  })
    .formatToParts(BigInt(whole))
    .map((part) =>
      part.type === "fraction" ? fraction.padEnd(2, "0") : part.value,
    )
    .join("");
};

function csvCell(value: unknown) {
  const text = String(value ?? "");
  const safe = /^\s*[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function balance(row: ListedInvoice) {
  const units = moneyUnits(row.amount) - moneyUnits(row.amountPaid);
  return moneyString(units < 0n ? 0n : units);
}

async function exportUpcoming(filters: InvoiceFilters) {
  const rows: ListedInvoice[] = [];
  let page = 1;
  let total = 0;
  do {
    const response = await invoicesApi.list({
      ...filters,
      page,
      pageSize: 100,
    });
    rows.push(...response.data);
    total = response.meta.total;
    if (!response.data.length) break;
    page++;
  } while (rows.length < total);
  const cells = [
    [
      "Invoice",
      "Client",
      "Due date",
      "Currency",
      "Total",
      "Paid",
      "Balance",
      "Status",
    ],
    ...rows.map((row) => [
      row.invoiceNumber,
      row.customerName,
      row.dueDate,
      row.currency,
      row.amount,
      row.amountPaid,
      balance(row),
      row.displayStatus,
    ]),
  ];
  const url = URL.createObjectURL(
    new Blob(
      ["\uFEFF", cells.map((row) => row.map(csvCell).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  const file = document.createElement("a");
  file.href = url;
  file.download = `cetld-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
  file.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function UpcomingInvoices({ workspaceId }: { workspaceId: string }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] =
    useState<NonNullable<InvoiceFilters["upcoming"]>>("all");
  const [page, setPage] = useState(1);
  const filters = {
    workspaceId,
    upcoming: status,
    search: search.trim(),
    page,
    pageSize: 20,
  };
  const data = useInvoices(filters);
  const csv = useMutation({ mutationFn: exportUpcoming });
  const newInvoice = `/invoices?workspaceId=${encodeURIComponent(workspaceId)}#new-invoice`;
  return (
    <div className="legacy-ui">
      <section className="panel" aria-labelledby="upcoming-invoices">
        <div className="panel-head">
          <div>
            <h2 id="upcoming-invoices">Upcoming invoices</h2>
            <p>Open · sorted by due date</p>
          </div>
          <button
            type="button"
            className="btn small"
            disabled={csv.isPending}
            onClick={() => csv.mutate(filters)}
          >
            <LegacyIcon name="download" /> Export
          </button>
        </div>
        <div className="search-row">
          <label className="search">
            <LegacyIcon name="search" />
            <input
              aria-label="Search invoices"
              placeholder="Search client or invoice…"
              maxLength={100}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </label>
          <select
            className="filter"
            aria-label="Filter invoice status"
            value={status}
            onChange={(event) => {
              const selected = statuses.find(
                ([value]) => value === event.target.value,
              );
              if (selected) {
                setStatus(selected[0]);
                setPage(1);
              }
            }}
          >
            {statuses.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {csv.isError && (
          <p className="error" role="alert">
            Could not export invoices. Try again.
          </p>
        )}
        <QueryBoundary query={data}>
          {({ data: rows, meta }) => (
            <>
              {rows.length ? (
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Scrollable table"
                >
                  <table className="responsive-table invoice-table">
                    <caption className="sr-only">
                      Invoice balances and follow-up state
                    </caption>
                    <thead>
                      <tr>
                        <th>Client / invoice</th>
                        <th>Due date</th>
                        <th>Status</th>
                        <th className="num">Balance</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id}>
                          <td data-label="Client / invoice">
                            <Link
                              className="invoice-open"
                              href={`/invoices/${row.id}`}
                            >
                              <strong>
                                {row.customerName ?? "Unlinked invoice"}
                              </strong>
                              <small>{row.invoiceNumber}</small>
                            </Link>
                          </td>
                          <td data-label="Due date">
                            {row.dueDate
                              ? new Date(
                                  row.dueDate + "T12:00:00",
                                ).toLocaleDateString("en-IN", {
                                  day: "numeric",
                                  month: "short",
                                  year: "numeric",
                                })
                              : "Not provided"}
                          </td>
                          <td data-label="Status">
                            <span
                              className={`tag ${row.displayStatus.toLowerCase().replaceAll(" ", "-")}`}
                            >
                              {row.displayStatus}
                            </span>
                          </td>
                          <td data-label="Balance" className="num">
                            <strong>
                              {amount(balance(row), row.currency)}
                            </strong>
                            <small>
                              {row.financialStatus === "draft"
                                ? "Unissued draft balance (not yet receivable)"
                                : "Outstanding balance"}
                            </small>
                            {moneyUnits(row.amountPaid) > 0n && (
                              <small>
                                {amount(row.amountPaid, row.currency)} paid
                              </small>
                            )}
                          </td>
                          <td data-label="Open" className="row-action">
                            <Link
                              className="btn ghost square"
                              href={`/invoices/${row.id}`}
                              aria-label={`View invoice ${row.invoiceNumber}`}
                            >
                              <LegacyIcon name="arrow" />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">
                  <LegacyIcon name="invoice" />
                  <h3>
                    {search || status !== "all"
                      ? "No matching invoices"
                      : "No invoices in view"}
                  </h3>
                  <p>
                    {search || status !== "all"
                      ? "Try another search or status."
                      : "Track a balance. Prepare a follow-up."}
                  </p>
                  <Link className="btn primary" href={newInvoice}>
                    Add invoice <LegacyIcon name="plus" />
                  </Link>
                </div>
              )}
              {!!meta.total && (
                <div className="panel-foot">
                  {meta.total} invoice{meta.total === 1 ? "" : "s"} · Currency
                  shown per invoice
                </div>
              )}
              {(page > 1 || page * meta.pageSize < meta.total) && (
                <div className="panel-foot row between">
                  <button
                    className="btn small"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </button>
                  <button
                    className="btn small"
                    disabled={page * meta.pageSize >= meta.total}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </QueryBoundary>
      </section>
    </div>
  );
}
