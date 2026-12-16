import "server-only";
import { and, eq, sql } from "drizzle-orm";
import {
  invoiceCorrectionAudits,
  invoiceLifecycleProposals,
  invoiceReopeningProposals,
  invoices,
  paymentReversals,
  payments,
} from "@/server/db/schema";
import { ConflictError } from "@/server/lib/errors";
import { createLifecycleService } from "../invoices/lifecycle.service";
import {
  lifecycleRepository,
  withLockedLifecycle,
} from "../invoices/lifecycle.repository";
import { createPaymentService } from "../invoices/payments.service";
import { withLockedPayment } from "../invoices/payments.repository";
import { reopeningLedger, reopeningUpdate } from "../invoices/reopening-plan";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import type { WorkerTx } from "./db";
import type { InvoiceRequest } from "./invoice-command";
import { invoiceScope, type FixtureInvoice } from "./invoice-context";
import { accountingFacts, currentAccountingCustomer } from "./invoice-effects";
import { fixtureAuthority } from "./recipient-scope";
import { planFixtureReminderApproval } from "./reminders";
import { invoiceEffects, outbox, recipients, reminders } from "./schema";

export type InvoiceWorkflow = {
  invoice: FixtureInvoice;
  recipientId: string;
  phone: string;
  eventId: string;
  now: Date;
  accountingEnabled: boolean;
};
export function blockInvoiceAction(code: string): never {
  throw new ConflictError(code, "Invoice action requires review");
}
function scoped(invoice: FixtureInvoice) {
  return invoiceScope({
    workspaceId: invoice.workspaceId,
    invoiceId: invoice.id,
  });
}
function updateInvoice(
  tx: WorkerTx,
  invoice: FixtureInvoice,
  values: Partial<typeof invoices.$inferInsert>,
) {
  return tx.update(invoices).set(values).where(scoped(invoice));
}
const money = (amount: string) => moneyString(moneyUnits(amount));
const pausedMetadata = (invoice: FixtureInvoice) => ({
  ...invoice.metadata,
  followup_state: "paused",
  next_follow_up_at: null,
});

async function paymentHistory(tx: WorkerTx, invoice: FixtureInvoice) {
  const receipts = await tx
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.invoiceId, invoice.id),
        eq(payments.workspaceId, invoice.workspaceId),
      ),
    )
    .for("share");
  const reversals = await tx
    .select({ id: paymentReversals.paymentId })
    .from(paymentReversals)
    .where(
      and(
        eq(paymentReversals.invoiceId, invoice.id),
        eq(paymentReversals.workspaceId, invoice.workspaceId),
      ),
    )
    .for("share");
  const reversed = new Set(reversals.map((row) => row.id));
  if (
    receipts.some(
      (row) =>
        row.externalProvider ||
        row.externalPaymentId ||
        row.metadata.accounting_provider,
    ) ||
    receipts
      .filter((row) => !reversed.has(row.id))
      .reduce((sum, row) => sum + moneyUnits(row.amount), 0n) !==
      moneyUnits(invoice.amountPaid)
  )
    blockInvoiceAction("INVOICE_LEDGER_UNVERIFIED");
  return { receipts, reversed: [...reversed] };
}

async function lifecycle(tx: WorkerTx, invoice: FixtureInvoice) {
  const [risk] = await tx.execute<{ had_sent: boolean; active: boolean }>(sql`
    select exists (select 1 from ${reminders} where ${reminders.workspaceId}=${invoice.workspaceId}
      and ${reminders.invoiceId}=${invoice.id} and ${reminders.state}='sent') as had_sent,
    exists (select 1 from ${reminders} inner join ${outbox} on ${outbox.reminderId}=${reminders.id}
      where ${reminders.workspaceId}=${invoice.workspaceId} and ${reminders.invoiceId}=${invoice.id}
      and ${outbox.state} in ('handoff','quarantined')) as active`);
  return createLifecycleService({
    ...lifecycleRepository,
    withLockedInvoice: (userId, invoiceId, run) =>
      withLockedLifecycle(tx, userId, invoiceId, run, {
        hadSentReminder: risk.had_sent,
        activeDispatch: risk.active,
      }),
  });
}

function accountingScope(scope: InvoiceWorkflow) {
  return and(
    eq(invoiceEffects.workspaceId, scope.invoice.workspaceId),
    eq(invoiceEffects.invoiceId, scope.invoice.id),
    eq(invoiceEffects.recipientId, scope.recipientId),
    eq(invoiceEffects.kind, "accounting"),
  );
}
async function accountingApproval(tx: WorkerTx, scope: InvoiceWorkflow) {
  const { invoice, accountingEnabled } = scope;
  const [job] = await tx
    .select()
    .from(invoiceEffects)
    .where(accountingScope(scope))
    .for("share");
  const customer = await currentAccountingCustomer(tx, invoice);
  if (
    !accountingEnabled ||
    !job ||
    !job.accountingBinding ||
    job.accountingBinding.workspaceId !== invoice.workspaceId ||
    job.state !== "awaiting_approval" ||
    invoice.status !== "uploaded" ||
    invoice.financialStatus !== "draft" ||
    !invoice.issueDate ||
    !invoice.dueDate ||
    !invoice.customerId ||
    moneyUnits(invoice.amountPaid) !== 0n ||
    !customer ||
    accountingFacts(invoice, customer) !== job.expectedFacts
  )
    blockInvoiceAction("ACCOUNTING_APPROVAL_UNAVAILABLE");
  return job.accountingBinding;
}
function accountingPreview(invoice: FixtureInvoice, accountId: string) {
  return `Approve accounting handoff for invoice ${invoice.invoiceNumber}, ${invoice.currency} ${money(invoice.amount)}, to the Zoho Books account ending in ${accountId.slice(-4)}? Reply yes to this message to confirm, or cancel to discard it.`;
}

async function reminderApproval(tx: WorkerTx, invoice: FixtureInvoice) {
  if (
    !invoice.nextFollowUpAt ||
    invoice.followupState !== "scheduled" ||
    !invoice.dueDate ||
    !["open", "sent", "overdue", "partially_paid"].includes(
      invoice.financialStatus,
    ) ||
    moneyUnits(invoice.amount) <= moneyUnits(invoice.amountPaid) ||
    !invoice.customerId
  )
    blockInvoiceAction("REMINDER_NOT_ELIGIBLE");
  await paymentHistory(tx, invoice);
  const [recipient] = await tx
    .select({ id: recipients.id })
    .from(recipients)
    .where(
      and(
        eq(recipients.workspaceId, invoice.workspaceId),
        eq(recipients.customerId, invoice.customerId),
      ),
    )
    .limit(2)
    .then((found) => (found.length === 1 ? found : []));
  if (!recipient) blockInvoiceAction("REMINDER_RECIPIENT_UNVERIFIED");
  const authority = await fixtureAuthority(
    tx,
    { workspaceId: invoice.workspaceId, recipientId: recipient.id },
    "invoice_updates",
  );
  if (authority.error || authority.audience !== "customer")
    blockInvoiceAction("REMINDER_RECIPIENT_UNVERIFIED");
  const occurrence = {
    workspaceId: invoice.workspaceId,
    recipientId: recipient.id,
    invoiceId: invoice.id,
  };
  const [existing] = await tx
    .select({ id: reminders.id })
    .from(reminders)
    .where(
      and(
        eq(reminders.workspaceId, invoice.workspaceId),
        eq(reminders.invoiceId, invoice.id),
        eq(reminders.scheduledFor, invoice.nextFollowUpAt),
      ),
    )
    .limit(1);
  if (existing) blockInvoiceAction("REMINDER_ALREADY_PLANNED");
  let approval;
  try {
    approval = await planFixtureReminderApproval(tx, occurrence);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "FIXTURE_REMINDER_APPROVAL_UNAVAILABLE"
    )
      blockInvoiceAction("REMINDER_APPROVAL_UNAVAILABLE");
    throw error;
  }
  return {
    ...occurrence,
    approval,
    scheduledFor: invoice.nextFollowUpAt,
    revision: invoice.revision,
    epoch: invoice.automationVersion,
  };
}

async function ledgerForReopening(tx: WorkerTx, invoice: FixtureInvoice) {
  const history = await paymentHistory(tx, invoice);
  return reopeningLedger(invoice, history.receipts, history.reversed);
}

function requireLocalReceivable(
  invoice: FixtureInvoice,
  action: InvoiceRequest["action"],
) {
  if (
    !invoice.lifecycleRiskVerified ||
    invoice.metadata.invoice_direction !== "receivable" ||
    invoice.externalProvider ||
    invoice.externalInvoiceId ||
    invoice.metadata.bookkeeping_record_id ||
    invoice.metadata.accounting_provider ||
    invoice.metadata.bookkeeping_provider ||
    (invoice.deletedAt && action !== "restore")
  )
    blockInvoiceAction("INVOICE_MANAGED_OR_UNVERIFIED");
}

async function paymentPlan(
  tx: WorkerTx,
  invoice: FixtureInvoice,
  request: InvoiceRequest,
) {
  await paymentHistory(tx, invoice);
  if (request.action === "payment" && request.currency !== invoice.currency)
    blockInvoiceAction("INVOICE_CURRENCY_MISMATCH");
  const balance = moneyUnits(invoice.amount) - moneyUnits(invoice.amountPaid);
  const amount =
    request.action === "payment" ? moneyUnits(request.amount) : balance;
  if (
    amount <= 0n ||
    amount > balance ||
    ["paid", "void", "cancelled"].includes(invoice.financialStatus)
  )
    blockInvoiceAction("INVOICE_PAYMENT_INVALID");
  return moneyString(amount);
}

async function correctionAllowed(
  tx: WorkerTx,
  invoice: FixtureInvoice,
  request: InvoiceRequest,
) {
  if (["paid", "void", "cancelled"].includes(invoice.financialStatus))
    blockInvoiceAction("INVOICE_CORRECTION_UNAVAILABLE");
  if (
    request.action === "date" &&
    invoice.issueDate &&
    request.date < invoice.issueDate
  )
    blockInvoiceAction("INVOICE_DATE_INVALID");
  if (request.action === "total") {
    const history = await paymentHistory(tx, invoice);
    if (
      moneyUnits(request.amount) <= 0n ||
      request.currency !== invoice.currency ||
      moneyUnits(invoice.amountPaid) !== 0n ||
      history.receipts.length ||
      invoice.metadata.tax != null ||
      invoice.metadata.subtotal != null ||
      (Array.isArray(invoice.metadata.line_items) &&
        invoice.metadata.line_items.length)
    )
      blockInvoiceAction("TOTAL_REQUIRES_RECONCILIATION");
  }
}

export async function prepareInvoiceChange(
  tx: WorkerTx,
  scope: InvoiceWorkflow,
  request: InvoiceRequest,
) {
  const { invoice, eventId, now, phone } = scope;
  requireLocalReceivable(invoice, request.action);
  const quote =
    " Reply yes to this message to confirm, or cancel to discard it.";
  switch (request.action) {
    case "date":
    case "total":
      await correctionAllowed(tx, invoice, request);
      return request.action === "date"
        ? `Set the due date for invoice ${invoice.invoiceNumber} to ${request.date} and pause follow-ups?${quote}`
        : `Change invoice ${invoice.invoiceNumber} from ${invoice.currency} ${money(invoice.amount)} to ${invoice.currency} ${money(request.amount)} and pause follow-ups?${quote}`;
    case "payment":
    case "settle":
      return `Record a payment of ${invoice.currency} ${await paymentPlan(tx, invoice, request)} against invoice ${invoice.invoiceNumber}?${quote}`;
    case "pause":
      if (["paid", "void", "cancelled"].includes(invoice.financialStatus))
        blockInvoiceAction("INVOICE_TERMINAL");
      return `Pause follow-ups for invoice ${invoice.invoiceNumber}?${quote}`;
    case "restore":
      if (!invoice.deletedAt || invoice.deletedBy !== invoice.ownerId)
        blockInvoiceAction("INVOICE_NOT_DELETED");
      return `Restore invoice ${invoice.invoiceNumber} with follow-ups paused or cancelled?${quote}`;
    case "delete": {
      const service = await lifecycle(tx, invoice);
      const result = await service.act(invoice.ownerId, invoice.id, {
        action: "prepare",
        key: eventId,
      });
      return result.hadPayment || result.hadSentReminder
        ? `Delete invoice ${invoice.invoiceNumber} from the active list and preserve its history? Reply DELETE ${invoice.invoiceNumber} to this message, or cancel.`
        : `Delete invoice ${invoice.invoiceNumber} from the active list and preserve its history?${quote}`;
    }
    case "reopen": {
      const ledger = await ledgerForReopening(tx, invoice);
      if (ledger.alreadyUnpaid) blockInvoiceAction("ALREADY_UNPAID");
      await tx.insert(invoiceReopeningProposals).values({
        workspaceId: invoice.workspaceId,
        ownerId: invoice.ownerId,
        phone,
        invoiceId: invoice.id,
        sourceMessageId: eventId,
        invoiceNumber: invoice.invoiceNumber,
        currency: invoice.currency,
        amount: ledger.amount,
        expectedUpdatedAt: invoice.updatedAt,
        ledgerFingerprint: ledger.fingerprint,
        paymentIds: ledger.active.map((row) => row.id),
        expiresAt: new Date(now.getTime() + 600_000),
      });
      return `Reopen invoice ${invoice.invoiceNumber} and reverse its recorded allocation of ${invoice.currency} ${ledger.amount}? No refund will be issued.${quote}`;
    }
    case "reminder": {
      const { approval } = await reminderApproval(tx, invoice);
      return `Reminder preview:\n${approval.body}\nApprove this reminder for its scheduled time?${quote}`;
    }
    case "accounting": {
      const binding = await accountingApproval(tx, scope);
      return accountingPreview(invoice, binding.accountId);
    }
    default:
      blockInvoiceAction("INVOICE_ACTION_INVALID");
  }
}

export async function decideInvoiceChange(
  tx: WorkerTx,
  scope: InvoiceWorkflow,
  request: InvoiceRequest,
  decision: {
    sourceId: string;
    accepted: boolean;
    confirmation: string;
    preview: string;
  },
) {
  const { invoice, eventId, now } = scope;
  const { sourceId, accepted, confirmation } = decision;
  requireLocalReceivable(invoice, request.action);
  if (
    accepted &&
    request.action !== "delete" &&
    confirmation.toLowerCase() !== "yes"
  )
    blockInvoiceAction("INVOICE_CONFIRMATION_INVALID");
  if (request.action === "delete") {
    const [proposal] = await tx
      .select({ id: invoiceLifecycleProposals.id })
      .from(invoiceLifecycleProposals)
      .where(
        and(
          eq(invoiceLifecycleProposals.workspaceId, invoice.workspaceId),
          eq(invoiceLifecycleProposals.invoiceId, invoice.id),
          eq(invoiceLifecycleProposals.ownerId, invoice.ownerId),
          eq(invoiceLifecycleProposals.idempotencyKey, sourceId),
        ),
      );
    if (!proposal) blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
    const service = await lifecycle(tx, invoice);
    await service.act(
      invoice.ownerId,
      invoice.id,
      accepted
        ? {
            action: "confirm",
            key: eventId,
            proposalId: proposal.id,
            confirmation,
          }
        : { action: "cancel", key: eventId, proposalId: proposal.id },
    );
    return accepted
      ? "Invoice removed from the active list. Its history was preserved."
      : "Invoice action canceled.";
  }
  if (request.action === "reopen") {
    const scope = and(
      eq(invoiceReopeningProposals.workspaceId, invoice.workspaceId),
      eq(invoiceReopeningProposals.invoiceId, invoice.id),
      eq(invoiceReopeningProposals.ownerId, invoice.ownerId),
      eq(invoiceReopeningProposals.sourceMessageId, sourceId),
    );
    const [proposal] = await tx
      .select()
      .from(invoiceReopeningProposals)
      .where(scope)
      .for("update");
    if (!proposal || proposal.state !== "pending" || proposal.expiresAt <= now)
      blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
    if (accepted) {
      const ledger = await ledgerForReopening(tx, invoice);
      if (
        ledger.fingerprint !== proposal.ledgerFingerprint ||
        ledger.alreadyUnpaid ||
        ledger.amount !== money(proposal.amount) ||
        proposal.expectedUpdatedAt.toISOString() !==
          invoice.updatedAt.toISOString()
      )
        blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
      await tx.insert(paymentReversals).values(
        ledger.active.map((row) => ({
          workspaceId: invoice.workspaceId,
          invoiceId: invoice.id,
          paymentId: row.id,
          proposalId: proposal.id,
          amount: row.amount,
          actorId: invoice.ownerId,
        })),
      );
      const [clock] = await tx.execute<{ today: string }>(
        sql`select (clock_timestamp() at time zone coalesce((select default_timezone from workspace_settings where workspace_id=${invoice.workspaceId}),'UTC'))::date::text as today`,
      );
      await updateInvoice(tx, invoice, reopeningUpdate(invoice, clock.today));
    }
    await tx
      .update(invoiceReopeningProposals)
      .set({
        state: accepted ? "confirmed" : "cancelled",
        decisionMessageId: eventId,
        result: accepted
          ? { cashRefund: false, paymentHistoryPreserved: true }
          : null,
      })
      .where(scope);
    return accepted
      ? "Invoice reopened. Payment history was preserved and follow-ups are paused."
      : "Invoice action canceled.";
  }
  if (!accepted) return "Invoice action canceled.";
  switch (request.action) {
    case "date":
    case "total": {
      await correctionAllowed(tx, invoice, request);
      const before = {
        amount: money(invoice.amount),
        due_date: invoice.dueDate,
      };
      const after =
        request.action === "date"
          ? { ...before, due_date: request.date }
          : { ...before, amount: money(request.amount) };
      await updateInvoice(tx, invoice, {
        amount: after.amount,
        dueDate: after.due_date,
        followupState: "paused",
        nextFollowUpAt: null,
        metadata: {
          ...pausedMetadata(invoice),
          ...(request.action === "total"
            ? { outstanding_amount: after.amount }
            : {}),
        },
      });
      await tx.insert(invoiceCorrectionAudits).values({
        workspaceId: invoice.workspaceId,
        ownerId: invoice.ownerId,
        invoiceId: invoice.id,
        sourceKind: "whatsapp",
        sourceEventId: eventId,
        values: request,
        beforeSnapshot: before,
        afterSnapshot: after,
      });
      return "Invoice correction recorded. Follow-ups are paused.";
    }
    case "payment":
    case "settle": {
      const amount = await paymentPlan(tx, invoice, request);
      const service = createPaymentService({
        withLockedInvoice: (userId, id, key, run) =>
          withLockedPayment(tx, userId, id, key, run),
      });
      await service.record(invoice.ownerId, invoice.id, {
        settleRemaining: request.action === "settle",
        amount: request.action === "payment" ? amount : undefined,
        idempotencyKey: eventId,
        reference: null,
      });
      return "Payment recorded in the test ledger.";
    }
    case "pause":
      await updateInvoice(tx, invoice, {
        followupState: "paused",
        nextFollowUpAt: null,
        metadata: pausedMetadata(invoice),
      });
      return "Invoice follow-ups paused.";
    case "restore": {
      const service = await lifecycle(tx, invoice);
      await service.act(invoice.ownerId, invoice.id, {
        action: "restore",
        key: eventId,
      });
      return "Invoice restored with follow-ups held.";
    }
    case "reminder": {
      const plan = await reminderApproval(tx, invoice);
      if (
        decision.preview !==
        `Reminder preview:\n${plan.approval.body}\nApprove this reminder for its scheduled time? Reply yes to this message to confirm, or cancel to discard it.`
      )
        blockInvoiceAction("REMINDER_APPROVAL_CHANGED");
      const [saved] = await tx
        .insert(reminders)
        .values(plan)
        .onConflictDoNothing()
        .returning({ id: reminders.id });
      if (!saved) blockInvoiceAction("REMINDER_ALREADY_PLANNED");
      return "Reminder approved for the scheduled tick in the test workspace.";
    }
    case "accounting": {
      const binding = await accountingApproval(tx, scope);
      if (decision.preview !== accountingPreview(invoice, binding.accountId))
        blockInvoiceAction("ACCOUNTING_APPROVAL_CHANGED");
      await tx
        .update(invoiceEffects)
        .set({ state: "pending", approvedEventId: eventId })
        .where(accountingScope(scope));
      return "Accounting handoff approved for the test workspace.";
    }
    default:
      blockInvoiceAction("INVOICE_ACTION_INVALID");
  }
}
