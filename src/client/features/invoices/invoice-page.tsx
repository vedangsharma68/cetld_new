"use client";
import { CorrectionHistory } from "./correction-history";
import { InvoicePhotoField } from "./invoice-photo-field";
import { InvoiceCustomerField } from "./invoice-customer-field";
import { useLifecycleState } from "@/client/queries/lifecycle.queries";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LifecycleForm, RestoreInvoice } from "./lifecycle-form";
import { ReopeningForm } from "./reopening-form";
import { PaymentForm } from "./payment-form";
import { useForm, useWatch } from "react-hook-form";
import { useMutation } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  createInvoiceSchema,
  type CreateInvoiceInput,
  type InvoiceFilters,
} from "@/shared/schemas/invoices.schema";
import {
  useInvoices,
  useCreateInvoice,
  useUploadInvoice,
  useDownloadInvoice,
  useIssueInvoice,
} from "@/client/queries/invoices.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import { useBusinessSettings } from "@/client/queries/settings.queries";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { invoiceBalance } from "@/client/features/legacy-ui/invoice-balance";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { LegacyIntro } from "@/client/features/legacy-ui/legacy-intro";
import { FormField } from "@/client/components/common/form-field";
import { toUserMessage } from "@/client/lib/errors";
import { applyServerErrors } from "@/client/lib/form-errors";
import { exportInvoiceList } from "./export-invoice-list";

const ledgerStatuses = [
  ["all", "All"],
  ["open", "Open"],
  ["overdue", "Overdue"],
  ["due-today", "Due today"],
  ["paid", "Paid"],
] as const;
export function InvoicePage({
  initialWorkspaceId,
}: {
  initialWorkspaceId?: string | string[];
}) {
  const businesses = useWorkspaces();
  return (
    <>
      <QueryBoundary query={businesses}>
        {(rows) => {
          if (
            initialWorkspaceId !== undefined &&
            !rows.some(({ id }) => id === initialWorkspaceId)
          ) {
            return (
              <>
                <LegacyIntro
                  title="Invoice ledger"
                  description="Balances, due dates & follow-ups."
                />
                <p>This business is unavailable.</p>
                <Link href="/invoices" className="underline">
                  Open invoice ledger
                </Link>
              </>
            );
          }
          const workspaceId =
            typeof initialWorkspaceId === "string"
              ? initialWorkspaceId
              : (rows[0]?.id ?? "");
          return (
            <InvoiceBusiness
              key={workspaceId}
              initialWorkspaceId={workspaceId}
              businesses={rows}
            />
          );
        }}
      </QueryBoundary>
    </>
  );
}
function InvoiceBusiness({
  initialWorkspaceId,
  businesses,
}: {
  initialWorkspaceId: string;
  businesses: {
    id: string;
    name: string;
    canManageLifecycle: boolean;
    canReadBusinessRecords: boolean;
  }[];
}) {
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId);
  const [search, setSearch] = useState("");
  const [ledgerStatus, setLedgerStatus] =
    useState<NonNullable<InvoiceFilters["ledgerStatus"]>>("all");
  const [page, setPage] = useState(1);
  const draftDialog = useRef<HTMLDialogElement>(null);
  const editedFields = useRef(new Set<string>());
  const [draftVersion, setDraftVersion] = useState(0);
  const [photo, setPhoto] = useState<File | null>(null);
  const [printedCustomer, setPrintedCustomer] = useState("");
  const [readingPhoto, setReadingPhoto] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState("");
  const canManageLifecycle =
    businesses.find((w) => w.id === workspaceId)?.canManageLifecycle === true;
  const filters = {
    workspaceId,
    page,
    pageSize: 20,
    search: search.trim(),
    ledgerStatus,
  };
  const list = useInvoices(filters);
  const csv = useMutation({ mutationFn: exportInvoiceList });
  const create = useCreateInvoice(),
    upload = useUploadInvoice(),
    download = useDownloadInvoice(),
    issue = useIssueInvoice();
  const lifecycle = useLifecycleState(workspaceId);
  const settings = useBusinessSettings(workspaceId);
  const form = useForm<CreateInvoiceInput>({
    resolver: zodResolver(createInvoiceSchema),
    defaultValues: {
      workspaceId,
      invoiceNumber: "",
      amount: "0.00",
      currency: "INR",
      customerId: null,
    },
  });
  const currency =
    createInvoiceSchema.shape.currency.safeParse(
      settings.data?.settings?.defaultCurrency,
    ).data ?? "INR";
  const { resetField } = form;
  const customerId = useWatch({ control: form.control, name: "customerId" });
  useEffect(() => {
    if (!photo && !editedFields.current.has("currency")) {
      resetField("currency", { defaultValue: currency });
    }
  }, [workspaceId, currency, photo, resetField]);
  const rowError = download.error ?? issue.error;
  const submitting = create.isPending || upload.isPending;
  useEffect(() => {
    function openFromHash() {
      const dialog = draftDialog.current;
      if (window.location.hash === "#new-invoice" && dialog && !dialog.open)
        dialog.showModal();
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  return (
    <div className="min-w-0 max-w-full space-y-6">
      <LegacyIntro
        title="Invoice ledger"
        description="Balances, due dates & follow-ups."
      >
        <button
          type="button"
          className="btn primary"
          onClick={() => draftDialog.current?.showModal()}
        >
          <LegacyIcon name="plus" /> New invoice
        </button>
      </LegacyIntro>
      {lifecycle.error && <p role="alert">{toUserMessage(lifecycle.error)}</p>}
      {!!lifecycle.data?.deleted.length && (
        <section aria-label="Deleted invoices" className="space-y-3">
          <h2 className="text-xl font-semibold">Deleted invoices</h2>
          {lifecycle.data.deleted.map((row) => (
            <RestoreInvoice
              key={row.id}
              id={row.id}
              number={row.invoiceNumber}
              onRestored={() => {
                void lifecycle.refetch();
              }}
            />
          ))}
        </section>
      )}
      <label className="block">
        Business
        <select
          className="ml-3 rounded border p-2"
          value={workspaceId}
          disabled={create.isPending || upload.isPending}
          onChange={(e) => {
            editedFields.current.clear();
            setPhoto(null);
            setPrintedCustomer("");
            setReadingPhoto(false);
            setAttachmentNotice("");
            const selected = e.target.value;
            setWorkspaceId(selected);
            setPage(1);
            form.reset({
              workspaceId: selected,
              invoiceNumber: "",
              amount: "0.00",
              currency: "INR",
              customerId: null,
              issueDate: null,
              dueDate: null,
            });
          }}
        >
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <dialog
        id="dialog"
        className="new-invoice-dialog"
        ref={draftDialog}
        aria-labelledby="new-invoice-title"
        onCancel={(event) => {
          if (submitting) event.preventDefault();
        }}
        onClose={() => {
          if (window.location.hash === "#new-invoice")
            window.history.replaceState(
              window.history.state,
              "",
              window.location.pathname + window.location.search,
            );
        }}
      >
        <div className="dialog-head">
          <h2 id="new-invoice-title">New invoice</h2>
          <button
            type="button"
            className="btn ghost square"
            aria-label="Close dialog"
            disabled={submitting}
            onClick={() => draftDialog.current?.close()}
          >
            <LegacyIcon name="close" />
          </button>
        </div>
        <form
          id="new-invoice"
          className="invoice-entry-form"
          onChange={(event) => {
            const target = event.target;
            if (
              target instanceof HTMLInputElement ||
              target instanceof HTMLSelectElement
            )
              editedFields.current.add(target.name);
          }}
          onSubmit={(event) => {
            void form.handleSubmit(async (input) => {
              if (readingPhoto) return;
              setAttachmentNotice("");
              let invoice;
              try {
                invoice = await create.mutateAsync(input);
              } catch (error) {
                applyServerErrors(form, error);
                return;
              }
              setDraftVersion((version) => version + 1);
              editedFields.current.clear();
              setPrintedCustomer("");
              form.reset({
                workspaceId: input.workspaceId,
                currency: input.currency,
                invoiceNumber: "",
                amount: "0.00",
                customerId: null,
                issueDate: null,
                dueDate: null,
              });
              if (photo) {
                setPhoto(null);
                try {
                  await upload.mutateAsync({ id: invoice.id, file: photo });
                } catch (error) {
                  setAttachmentNotice(
                    `Draft ${invoice.invoiceNumber} was saved, but the original was not attached. ${toUserMessage(error)} Use Attach original to retry.`,
                  );
                }
              }
              draftDialog.current?.close();
            })(event);
          }}
        >
          <div className="dialog-body">
            <input type="hidden" {...form.register("workspaceId")} />
            <section
              className="form-section"
              aria-labelledby="invoice-upload-title"
            >
              <div className="section-heading">
                <span className="section-kicker">Optional</span>
                <h3 id="invoice-upload-title">Upload an invoice</h3>
              </div>
              <InvoicePhotoField
                key={`${workspaceId}:${draftVersion}`}
                workspaceId={workspaceId}
                photo={photo}
                disabled={submitting}
                onPhoto={(file) => {
                  setPhoto(file);
                  setPrintedCustomer("");
                  const defaults = {
                    invoiceNumber: "",
                    amount: file ? "" : "0.00",
                    currency,
                    issueDate: null,
                    dueDate: null,
                  };
                  for (const field of Object.keys(
                    defaults,
                  ) as (keyof typeof defaults)[]) {
                    if (!editedFields.current.has(field))
                      form.setValue(field, defaults[field]);
                  }
                }}
                onReading={setReadingPhoto}
                onReview={(suggestions) => {
                  setPrintedCustomer(suggestions.customerName ?? "");
                  for (const field of [
                    "invoiceNumber",
                    "amount",
                    "currency",
                    "issueDate",
                    "dueDate",
                  ] as const) {
                    if (
                      !editedFields.current.has(field) &&
                      suggestions[field] !== null
                    )
                      form.setValue(field, suggestions[field], {
                        shouldValidate: true,
                      });
                  }
                }}
              />
            </section>
            <section
              className="form-section invoice-details-section"
              aria-labelledby="invoice-basics-title"
            >
              <div className="section-heading">
                <h3 id="invoice-basics-title">Invoice details</h3>
              </div>
              <InvoiceCustomerField
                key={workspaceId + "-customer"}
                workspaceId={workspaceId}
                value={customerId ?? null}
                suggestedName={printedCustomer}
                onChange={(id) =>
                  form.setValue("customerId", id, {
                    shouldDirty: true,
                    shouldValidate: true,
                  })
                }
                error={form.formState.errors.customerId?.message}
              />
              <div className="invoice-detail-values">
                <div className="invoice-reference-field">
                  <FormField
                    label="Invoice number"
                    {...form.register("invoiceNumber")}
                    error={form.formState.errors.invoiceNumber?.message}
                  />
                </div>
                <FormField
                  label="Amount"
                  required
                  inputMode="decimal"
                  {...form.register("amount")}
                  error={form.formState.errors.amount?.message}
                />
                <div className="space-y-2">
                  <label
                    htmlFor="invoice-currency"
                    className="block text-sm font-medium"
                  >
                    Currency{" "}
                    <span aria-hidden="true" className="text-red-600">
                      *
                    </span>
                  </label>
                  <select
                    id="invoice-currency"
                    aria-label="Currency"
                    required
                    {...form.register("currency")}
                  >
                    {createInvoiceSchema.shape.currency.options.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="invoice-detail-dates">
                <FormField
                  label="Invoice date"
                  type="date"
                  {...form.register("issueDate", {
                    setValueAs: (value) => value || null,
                  })}
                  error={form.formState.errors.issueDate?.message}
                />
                <FormField
                  label="Due date"
                  type="date"
                  {...form.register("dueDate", {
                    setValueAs: (value) => value || null,
                  })}
                  error={form.formState.errors.dueDate?.message}
                />
              </div>
            </section>
            {create.error && <p role="alert">{toUserMessage(create.error)}</p>}
          </div>
          <div className="dialog-foot">
            <button
              type="button"
              className="btn ghost"
              disabled={submitting}
              onClick={() => draftDialog.current?.close()}
            >
              Cancel
            </button>
            <button
              disabled={
                create.isPending ||
                upload.isPending ||
                readingPhoto ||
                !workspaceId
              }
              className="btn primary"
            >
              Add invoice
            </button>
          </div>
        </form>
      </dialog>
      <section
        className="panel invoice-ledger-panel"
        aria-labelledby="invoice-ledger-heading"
      >
        {attachmentNotice && (
          <p className="notice ledger-feedback" role="status">
            {attachmentNotice}
          </p>
        )}
        {rowError && (
          <p role="alert" className="error ledger-feedback">
            {toUserMessage(rowError)}
          </p>
        )}
        <div className="panel-head">
          <div>
            <h2 id="invoice-ledger-heading">Invoice ledger</h2>
            <p>Find an invoice or manage its payments and original file.</p>
          </div>
          <button
            type="button"
            className="btn ghost ledger-button"
            disabled={csv.isPending || !workspaceId}
            onClick={() => csv.mutate(filters)}
          >
            <LegacyIcon name="download" /> Export
          </button>
        </div>
        <div className="search-row invoice-ledger-toolbar">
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
            value={ledgerStatus}
            onChange={(event) => {
              const selected = ledgerStatuses.find(
                ([value]) => value === event.target.value,
              );
              if (selected) {
                setLedgerStatus(selected[0]);
                setPage(1);
              }
            }}
          >
            {ledgerStatuses.map(([value, label]) => (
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
        <QueryBoundary query={list}>
          {({ data: rows, meta }) =>
            rows.length ? (
              <>
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Invoice list"
                >
                  <table className="responsive-table invoice-table invoice-ledger-table">
                    <thead>
                      <tr>
                        <th>Client / invoice</th>
                        <th>Due date</th>
                        <th>Status</th>
                        <th className="num">Balance</th>
                        <th>Original</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} role="row">
                          <td data-label="Client / invoice">
                            <Link
                              className="invoice-open"
                              href={`/invoices/${row.id}`}
                            >
                              {row.customerName ? (
                                <>
                                  <strong>{row.customerName}</strong>
                                  <small>{row.invoiceNumber}</small>
                                </>
                              ) : (
                                <strong>{row.invoiceNumber}</strong>
                              )}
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
                            {row.financialStatus === "draft" &&
                              row.displayStatus !== "Draft" && (
                                <small>Unissued draft</small>
                              )}
                          </td>
                          <td data-label="Balance" className="num">
                            <strong>
                              {row.currency} {invoiceBalance(row)}
                            </strong>
                            <small>Paid {row.amountPaid}</small>
                          </td>
                          <td data-label="Original">
                            {row.status === "uploaded"
                              ? "Uploaded"
                              : "Pending upload"}
                          </td>
                          <td
                            data-label="Actions"
                            className="ledger-actions-cell"
                          >
                            <div className="ledger-actions">
                              {row.status === "uploaded" ? (
                                <button
                                  type="button"
                                  className="btn ghost ledger-button"
                                  onClick={async () => {
                                    try {
                                      const signed = await download.mutateAsync(
                                        row.id,
                                      );
                                      window.open(
                                        signed.url,
                                        "_blank",
                                        "noopener,noreferrer",
                                      );
                                    } catch {
                                      /* Mutation error rendered above */
                                    }
                                  }}
                                >
                                  {row.mimeType === "application/pdf"
                                    ? "Download PDF"
                                    : "Download original"}
                                </button>
                              ) : (
                                <label className="btn ghost ledger-button ledger-attach relative cursor-pointer">
                                  Attach original
                                  <input
                                    aria-label={`Original for ${row.invoiceNumber}`}
                                    className="sr-only"
                                    type="file"
                                    accept="application/pdf,image/jpeg,image/png,image/webp"
                                    disabled={upload.isPending}
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      if (!file) return;
                                      e.target.value = "";
                                      setAttachmentNotice("");
                                      upload.mutate(
                                        { id: row.id, file },
                                        {
                                          onError: (error) =>
                                            setAttachmentNotice(
                                              `Could not attach the original to ${row.invoiceNumber}. ${toUserMessage(error)}`,
                                            ),
                                        },
                                      );
                                    }}
                                  />
                                </label>
                              )}
                              {businesses.find((b) => b.id === workspaceId)
                                ?.canReadBusinessRecords && (
                                <CorrectionHistory
                                  workspaceId={workspaceId}
                                  invoiceId={row.id}
                                />
                              )}
                              {canManageLifecycle &&
                                row.status === "uploaded" &&
                                row.customerId &&
                                !row.issuedAt &&
                                !["void", "cancelled"].includes(
                                  row.financialStatus,
                                ) && (
                                  <button
                                    className="btn ghost ledger-button"
                                    type="button"
                                    disabled={issue.isPending}
                                    onClick={() => {
                                      if (
                                        window.confirm(
                                          `Record that invoice ${row.invoiceNumber} was issued to its customer? This makes its status available to the customer.`,
                                        )
                                      )
                                        issue.mutate(row.id);
                                    }}
                                  >
                                    Record issuance
                                  </button>
                                )}
                              <PaymentForm
                                id={row.id}
                                invoiceNumber={row.invoiceNumber}
                              />
                              {canManageLifecycle && (
                                <ReopeningForm
                                  id={row.id}
                                  invoiceNumber={row.invoiceNumber}
                                  canReopen={
                                    (row.amountPaid !== "0" &&
                                      row.amountPaid !== "0.00") ||
                                    row.financialStatus === "paid"
                                  }
                                />
                              )}
                              <LifecycleForm
                                key={
                                  row.id +
                                  ":" +
                                  (lifecycle.data?.pending?.invoiceId === row.id
                                    ? lifecycle.data.pending.id
                                    : "none")
                                }
                                id={row.id}
                                invoiceNumber={row.invoiceNumber}
                                initialProposal={
                                  lifecycle.data?.pending?.invoiceId === row.id
                                    ? lifecycle.data.pending
                                    : null
                                }
                                onDeleted={() => {
                                  void lifecycle.refetch();
                                }}
                              />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="panel-foot">
                  {meta.total} {meta.total === 1 ? "invoice" : "invoices"} ·
                  Currency shown per invoice
                </div>
                {(page > 1 || page * meta.pageSize < meta.total) && (
                  <div className="panel-foot row between">
                    <button
                      type="button"
                      className="btn small"
                      disabled={page === 1}
                      onClick={() => setPage(page - 1)}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={page * meta.pageSize >= meta.total}
                      onClick={() => setPage(page + 1)}
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="empty">
                <h3>No matching invoices</h3>
                <p>Try another search or status.</p>
              </div>
            )
          }
        </QueryBoundary>
      </section>
    </div>
  );
}
