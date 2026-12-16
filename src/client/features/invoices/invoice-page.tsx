"use client";
import { CorrectionHistory } from "./correction-history";
import { InvoicePhotoField } from "./invoice-photo-field";
import { InvoiceCustomerField } from "./invoice-customer-field";
import { useLifecycleState } from "@/client/queries/lifecycle.queries";
import Link from "next/link";
import { useEffect, useState } from "react";
import { LifecycleForm, RestoreInvoice } from "./lifecycle-form";
import { ReopeningForm } from "./reopening-form";
import { PaymentForm } from "./payment-form";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  createInvoiceSchema,
  type CreateInvoiceInput,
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
import { FormField } from "@/client/components/common/form-field";
import { toUserMessage } from "@/client/lib/errors";
import { applyServerErrors } from "@/client/lib/form-errors";
export function InvoicePage({
  initialWorkspaceId,
}: {
  initialWorkspaceId?: string | string[];
}) {
  const businesses = useWorkspaces();
  return (
    <>
      <div className="page-intro">
        <div>
          <h1>Invoices</h1>
          <p>Balances, due dates &amp; follow-ups.</p>
        </div>
        <a href="#new-invoice" className="btn primary">
          <LegacyIcon name="plus" /> New invoice
        </a>
      </div>
      <QueryBoundary query={businesses}>
        {(rows) => {
          if (
            initialWorkspaceId !== undefined &&
            !rows.some(({ id }) => id === initialWorkspaceId)
          ) {
            return (
              <>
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
  const [photo, setPhoto] = useState<File | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState("");
  const canManageLifecycle =
    businesses.find((w) => w.id === workspaceId)?.canManageLifecycle === true;
  const filters = { workspaceId, page: 1, pageSize: 20 };
  const list = useInvoices(filters);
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
  const { getFieldState, resetField } = form;
  const customerId = useWatch({ control: form.control, name: "customerId" });
  useEffect(() => {
    if (!getFieldState("currency").isDirty) {
      resetField("currency", { defaultValue: currency });
    }
  }, [workspaceId, currency, getFieldState, resetField]);
  const error = create.error ?? upload.error ?? download.error ?? issue.error;
  return (
    <div className="min-w-0 max-w-full space-y-6">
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
            setPhoto(null);
            setReadingPhoto(false);
            setAttachmentNotice("");
            const selected = e.target.value;
            setWorkspaceId(selected);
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
      <form
        id="new-invoice"
        className="cetld-detail-panel grid scroll-mt-24 gap-4 p-5 md:grid-cols-3"
        onSubmit={form.handleSubmit(async (input) => {
          if (readingPhoto) return;
          setAttachmentNotice("");
          let invoice;
          try {
            invoice = await create.mutateAsync(input);
          } catch (error) {
            applyServerErrors(form, error);
            return;
          }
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
            } catch {
              setAttachmentNotice(
                `Draft ${invoice.invoiceNumber} was saved. Retry attaching the original from the invoice list.`,
              );
            }
          }
        })}
      >
        <input type="hidden" {...form.register("workspaceId")} />
        <InvoicePhotoField
          key={workspaceId}
          workspaceId={workspaceId}
          photo={photo}
          onPhoto={setPhoto}
          onReading={setReadingPhoto}
          onReview={(review) => {
            if (review.invoiceNumber)
              form.setValue("invoiceNumber", review.invoiceNumber, {
                shouldDirty: true,
                shouldValidate: true,
              });
            if (review.amount !== null)
              form.setValue("amount", review.amount, {
                shouldDirty: true,
                shouldValidate: true,
              });
            else if (!form.getFieldState("amount").isDirty)
              form.setValue("amount", "", { shouldValidate: true });
            if (review.currency)
              form.setValue("currency", review.currency, {
                shouldDirty: true,
                shouldValidate: true,
              });
            if (review.issueDate)
              form.setValue("issueDate", review.issueDate, {
                shouldDirty: true,
                shouldValidate: true,
              });
            if (review.dueDate)
              form.setValue("dueDate", review.dueDate, {
                shouldDirty: true,
                shouldValidate: true,
              });
          }}
        />
        <InvoiceCustomerField
          key={workspaceId + "-customer"}
          workspaceId={workspaceId}
          value={customerId ?? null}
          onChange={(id) =>
            form.setValue("customerId", id, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          error={form.formState.errors.customerId?.message}
        />
        <FormField
          label="Invoice number"
          {...form.register("invoiceNumber")}
          error={form.formState.errors.invoiceNumber?.message}
        />
        <FormField
          label="Amount"
          inputMode="decimal"
          {...form.register("amount")}
          error={form.formState.errors.amount?.message}
        />
        <label>
          Currency
          <select
            className="mt-2 w-full rounded border p-3"
            {...form.register("currency")}
          >
            {createInvoiceSchema.shape.currency.options.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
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
        {attachmentNotice && (
          <p role="status" className="md:col-span-3">
            {attachmentNotice}
          </p>
        )}
        <button
          disabled={
            create.isPending || upload.isPending || readingPhoto || !workspaceId
          }
          className="cetld-primary-action"
        >
          Add invoice
        </button>
      </form>
      {error && (
        <p role="alert" className="text-red-700">
          {toUserMessage(error)}
        </p>
      )}
      <QueryBoundary query={list} isEmpty={(data) => data.data.length === 0}>
        {(result) => (
          <section className="panel" aria-labelledby="invoice-ledger-heading">
            <div className="panel-head">
              <div>
                <h2 id="invoice-ledger-heading">Invoice ledger</h2>
                <p>View details · edit · record payment</p>
              </div>
            </div>
            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Invoice list"
            >
              <table className="responsive-table invoice-table">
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
                  {result.data.map((row) => (
                    <tr key={row.id} role="row">
                      <td data-label="Client / invoice">
                        <Link
                          className="invoice-open"
                          href={`/invoices/${row.id}`}
                        >
                          {row.customerName && (
                            <strong>{row.customerName}</strong>
                          )}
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
                      <td data-label="Actions" className="space-y-3">
                        {row.status === "uploaded" ? (
                          <button
                            className="underline"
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
                          <label className="relative cursor-pointer underline">
                            Attach original
                            <input
                              aria-label={`Original for ${row.invoiceNumber}`}
                              className="sr-only"
                              type="file"
                              accept="application/pdf,image/jpeg,image/png,image/webp"
                              disabled={upload.isPending}
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) upload.mutate({ id: row.id, file });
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
                              className="underline"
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
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </QueryBoundary>
      <p className="text-sm text-slate-500">Showing the first 20 invoices.</p>
    </div>
  );
}
