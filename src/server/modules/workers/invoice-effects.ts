import "server-only";
import { and, asc, eq, getTableColumns, lte, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { customers, invoices } from "@/server/db/schema";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import {
  PrivateOriginalConflict,
  type PrivateInvoiceWriter,
} from "@/server/lib/private-invoice-original";
import { assertFixtureDelivery } from "./delivery-control";
import { frameDigest } from "./delivery-frame";
import { quotedInvoiceTurn } from "./invoice-context";
import type { WorkerDb, WorkerTx } from "./db";
import type { AccountingBinding } from "./config";
import { fixtureAuthority } from "./recipient-scope";
import {
  fixtureInvoiceFiles,
  inbox,
  invoiceEffects,
  reviewConfirmations,
} from "./schema";

type Invoice = typeof invoices.$inferSelect;
type Effect = typeof invoiceEffects.$inferSelect;
export type InvoiceAccountingIntent = {
  invoiceId: string;
  workspaceId: string;
  ownerId: string;
  customerId: string;
  approvalId: string;
  expectedFacts: string;
  invoiceNumber: string;
  amount: string;
  currency: string;
  issueDate: string;
  dueDate: string;
  binding: AccountingBinding;
  customer: Pick<typeof customers.$inferSelect, "name" | "phone" | "email">;
  updatedAt: string;
  automationVersion: string;
  hasStructuredAmounts: boolean;
};
// Runtime adapters must enter the existing protected accounting protocol with
// this scoped approval. A fixture receipt is never provider ownership proof.
export type InvoiceAccountingHandoff = (
  intent: InvoiceAccountingIntent,
) => Promise<"verified" | "review">;
export const accountingFacts = (
  invoice: Pick<
    Invoice,
    | "id"
    | "workspaceId"
    | "ownerId"
    | "customerId"
    | "invoiceNumber"
    | "currency"
    | "amount"
    | "issueDate"
    | "dueDate"
    | "metadata"
  >,
  customer: Pick<typeof customers.$inferSelect, "name" | "phone" | "email">,
) =>
  frameDigest(
    JSON.stringify([
      invoice.id,
      invoice.workspaceId,
      invoice.ownerId,
      invoice.customerId,
      invoice.invoiceNumber,
      invoice.currency,
      moneyString(moneyUnits(invoice.amount)),
      invoice.issueDate,
      invoice.dueDate,
      customer.name,
      customer.phone,
      customer.email,
      invoice.metadata.subtotal ?? null,
      invoice.metadata.tax ?? null,
      invoice.metadata.line_items ?? null,
    ]),
  );

export async function currentAccountingCustomer(
  tx: WorkerTx,
  invoice: Pick<Invoice, "workspaceId" | "customerId">,
) {
  if (!invoice.customerId) return null;
  const [customer] = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, invoice.workspaceId),
        eq(customers.id, invoice.customerId),
      ),
    )
    .for("share");
  return customer && !customer.externalProvider && !customer.externalCustomerId
    ? customer
    : null;
}

async function currentInvoice(tx: WorkerTx, job: Effect) {
  const [invoice] = await tx
    .select({
      ...getTableColumns(invoices),
      preciseUpdatedAt: sql<string>`to_char(${invoices.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, job.workspaceId),
        eq(invoices.id, job.invoiceId),
      ),
    )
    .for("update");
  const [approval] = await tx
    .select({ id: reviewConfirmations.confirmationEventId })
    .from(reviewConfirmations)
    .where(
      and(
        eq(reviewConfirmations.workspaceId, job.workspaceId),
        eq(reviewConfirmations.recipientId, job.recipientId),
        eq(reviewConfirmations.savedInvoiceId, job.invoiceId),
      ),
    )
    .for("share");
  return approval && invoice && !invoice.deletedAt ? invoice : null;
}

async function updateEffect(
  tx: WorkerTx,
  job: Effect,
  values: PgUpdateSetSource<typeof invoiceEffects>,
) {
  await tx
    .update(invoiceEffects)
    .set(values)
    .where(eq(invoiceEffects.id, job.id));
}

async function acceptedAccountingApproval(tx: WorkerTx, job: Effect) {
  if (!job.approvedEventId) return false;
  const [event] = await tx
    .select()
    .from(inbox)
    .where(
      and(
        eq(inbox.workspaceId, job.workspaceId),
        eq(inbox.recipientId, job.recipientId),
        eq(inbox.id, job.approvedEventId),
        eq(inbox.state, "done"),
        eq(inbox.kind, "invoice_command"),
      ),
    )
    .for("share");
  if (
    event?.actionInput?.kind !== "invoice_decision" ||
    !event.actionInput.accepted
  )
    return false;
  const proof = await quotedInvoiceTurn(tx, event, event.actionInput.contextId);
  return (
    proof?.turn.subject === "proposal" &&
    proof.turn.decidedBy === event.id &&
    proof.turn.request?.action === "accounting" &&
    proof.turn.invoiceId === job.invoiceId
  );
}

export async function processPrivateInvoiceOriginal(
  db: WorkerDb,
  write: PrivateInvoiceWriter,
) {
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
    const [job] = await tx
      .select()
      .from(invoiceEffects)
      .where(
        and(
          eq(invoiceEffects.kind, "private_bucket"),
          eq(invoiceEffects.state, "pending"),
          lte(invoiceEffects.availableAt, sql`clock_timestamp()`),
        ),
      )
      .orderBy(asc(invoiceEffects.availableAt), asc(invoiceEffects.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return "idle";
    const invoice = await currentInvoice(tx, job);
    const authority = await fixtureAuthority(tx, job, "customer_service");
    const [file] = await tx
      .select()
      .from(fixtureInvoiceFiles)
      .where(
        and(
          eq(fixtureInvoiceFiles.workspaceId, job.workspaceId),
          eq(fixtureInvoiceFiles.invoiceId, job.invoiceId),
        ),
      )
      .for("share");
    const attempts = job.attempts + 1;
    let errorCode = "PRIVATE_ORIGINAL_CHANGED";
    try {
      if (
        !invoice ||
        authority.error ||
        authority.audience !== "owner" ||
        authority.recipient.ownerId !== invoice.ownerId ||
        invoice.status !== "pending_upload" ||
        invoice.metadata.worker_private_original_pending !== true ||
        !file ||
        invoice.ownerId !== file.ownerId ||
        invoice.filePath !== null ||
        invoice.fileSize !== null ||
        invoice.mimeType !== null ||
        invoice.originalFileName !== null ||
        job.expectedFacts !== file.sha256
      )
        throw new PrivateOriginalConflict();
      errorCode = "PRIVATE_ORIGINAL_UNAVAILABLE";
      await write(file);
    } catch (error) {
      const review = error instanceof PrivateOriginalConflict || attempts >= 5;
      await updateEffect(tx, job, {
        state: review ? "review" : "pending",
        errorCode,
        attempts,
        availableAt: sql`clock_timestamp() + (${30 * 2 ** (attempts - 1)} * interval '1 second')`,
      });
      return review ? "review" : "retry";
    }
    await tx
      .update(invoices)
      .set({
        status: "uploaded",
        filePath: file!.path,
        fileSize: file!.size,
        mimeType: file!.mimeType,
        originalFileName: file!.originalFileName,
        uploadedAt: sql`clock_timestamp()`,
        metadata: sql`${invoices.metadata} - 'worker_private_original_pending'`,
      })
      .where(
        and(
          eq(invoices.workspaceId, job.workspaceId),
          eq(invoices.id, job.invoiceId),
        ),
      );
    await updateEffect(tx, job, { state: "done", errorCode: null, attempts });
    return "done";
  });
}

// Claim before calling the adapter. An interrupted handoff is left dispatching
// for reconciliation. It cannot be picked up as a new accounting write.
export async function processInvoiceAccounting(
  db: WorkerDb,
  handoff: InvoiceAccountingHandoff,
  currentBinding: AccountingBinding | null,
) {
  const claim = await db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
    const [job] = await tx
      .select()
      .from(invoiceEffects)
      .where(
        and(
          eq(invoiceEffects.kind, "accounting"),
          eq(invoiceEffects.state, "pending"),
        ),
      )
      .orderBy(asc(invoiceEffects.availableAt), asc(invoiceEffects.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return null;
    await updateEffect(tx, job, { state: "dispatching", attempts: 1 });
    return job;
  });
  if (!claim) return "idle";
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
    const authority = await fixtureAuthority(tx, claim, "customer_service");
    const invoice = await currentInvoice(tx, claim);
    const customer = invoice && (await currentAccountingCustomer(tx, invoice));
    if (
      authority.error ||
      authority.audience !== "owner" ||
      authority.recipient.ownerId !== invoice?.ownerId ||
      !invoice.customerId ||
      !customer ||
      invoice.status !== "uploaded" ||
      invoice.financialStatus !== "draft" ||
      invoice.externalProvider ||
      invoice.externalInvoiceId ||
      moneyUnits(invoice.amountPaid) !== 0n ||
      !invoice.issueDate ||
      !invoice.dueDate ||
      !claim.approvedEventId ||
      !claim.accountingBinding ||
      claim.accountingBinding.workspaceId !== invoice.workspaceId ||
      !currentBinding ||
      !Object.entries(currentBinding).every(
        ([key, value]) =>
          claim.accountingBinding?.[key as keyof AccountingBinding] === value,
      ) ||
      accountingFacts(invoice, customer) !== claim.expectedFacts
    ) {
      await updateEffect(tx, claim, {
        state: "review",
        errorCode: "ACCOUNTING_FACTS_CHANGED",
      });
      return "review";
    }
    if (!(await acceptedAccountingApproval(tx, claim))) {
      await updateEffect(tx, claim, {
        state: "review",
        errorCode: "ACCOUNTING_APPROVAL_UNPROVEN",
      });
      return "review";
    }
    let outcome: Awaited<ReturnType<InvoiceAccountingHandoff>>;
    try {
      outcome = await handoff({
        invoiceId: invoice.id,
        workspaceId: invoice.workspaceId,
        ownerId: invoice.ownerId,
        customerId: invoice.customerId,
        approvalId: claim.approvedEventId,
        expectedFacts: claim.expectedFacts,
        invoiceNumber: invoice.invoiceNumber,
        amount: moneyString(moneyUnits(invoice.amount)),
        currency: invoice.currency,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        binding: claim.accountingBinding,
        customer: {
          name: customer.name,
          email: customer.email,
          phone: customer.phone,
        },
        updatedAt: invoice.preciseUpdatedAt,
        automationVersion: invoice.automationVersion.toString(),
        hasStructuredAmounts:
          invoice.metadata.tax != null ||
          invoice.metadata.subtotal != null ||
          (Array.isArray(invoice.metadata.line_items) &&
            invoice.metadata.line_items.length > 0),
      });
    } catch {
      await updateEffect(tx, claim, {
        state: "review",
        errorCode: "ACCOUNTING_HANDOFF_UNCERTAIN",
      });
      return "review";
    }
    await updateEffect(tx, claim, {
      state: outcome === "verified" ? "done" : "review",
      errorCode:
        outcome === "verified" ? null : "ACCOUNTING_HANDOFF_UNVERIFIED",
    });
    return outcome === "verified" ? "done" : "review";
  });
}
