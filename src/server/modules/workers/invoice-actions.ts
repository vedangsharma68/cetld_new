import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { invoices } from "@/server/db/schema";
import { AppError } from "@/server/lib/errors";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import type { WorkerTx } from "./db";
import { admitFixtureFrame, fixtureServiceReply } from "./delivery-frame";
import {
  fixtureInvoiceActionUnavailable,
  inboxPosition,
  invoiceTurnDigest,
  quotedInvoiceTurn,
  quotedReminder,
  turnLifetimeMs,
  type FixtureInvoice,
} from "./invoice-context";
import {
  blockInvoiceAction,
  decideInvoiceChange,
  prepareInvoiceChange,
} from "./invoice-mutations";
import { fixtureAuthority } from "./recipient-scope";
import { queueFixtureReply } from "./review-worker";
import { inbox, invoiceTurns } from "./schema";

type Event = typeof inbox.$inferSelect;

async function loadInvoice(
  tx: WorkerTx,
  event: Event,
  subject: { ownerId: string | null; customerId: string | null },
  input: { id?: string; number?: string; allowDeleted?: boolean },
) {
  if (!input.id && !input.number) return null;
  const found = await tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, event.workspaceId),
        subject.ownerId
          ? eq(invoices.ownerId, subject.ownerId)
          : subject.customerId
            ? eq(invoices.customerId, subject.customerId)
            : sql`false`,
        input.id ? eq(invoices.id, input.id) : undefined,
        input.number
          ? sql`lower(${invoices.invoiceNumber})=lower(${input.number})`
          : undefined,
        input.allowDeleted ? undefined : isNull(invoices.deletedAt),
      ),
    )
    .limit(2)
    .for("update");
  return found.length === 1 ? found[0] : null;
}

async function replyWithReference(
  tx: WorkerTx,
  event: Event,
  invoice: FixtureInvoice,
  text: string,
  now: Date,
  proposal?: typeof invoiceTurns.$inferInsert.request,
) {
  const turn = {
    workspaceId: event.workspaceId,
    recipientId: event.recipientId,
    eventId: event.id,
    invoiceId: invoice.id,
    revision: invoice.revision,
    subject: proposal ? "proposal" : "reference",
    request: proposal,
    expiresAt: new Date(now.getTime() + turnLifetimeMs),
  } satisfies Omit<typeof invoiceTurns.$inferInsert, "contentDigest">;
  await tx
    .insert(invoiceTurns)
    .values({ ...turn, contentDigest: invoiceTurnDigest(turn, text) });
  await queueFixtureReply(tx, event, { replyText: text });
}

async function contextualInvoice(
  tx: WorkerTx,
  event: Event,
  input: NonNullable<Event["actionInput"]>,
  now: Date,
) {
  if (input.kind !== "invoice_command" || input.number) return null;
  const quoted = await quotedInvoiceTurn(tx, event, input.contextId);
  if (
    quoted &&
    quoted.turn.expiresAt > now &&
    quoted.turn.subject === "reference"
  )
    return quoted.turn;
  if (input.request.action === "status" && input.contextId) {
    const reminder = await quotedReminder(tx, event, input.contextId);
    if (reminder) return { invoiceId: reminder.invoiceId, revision: null };
  }
  return null;
}

async function processCommand(
  tx: WorkerTx,
  event: Event,
  accountingEnabled: boolean,
) {
  const input = event.actionInput;
  const authority = await fixtureAuthority(tx, event, "customer_service");
  if (authority.error) blockInvoiceAction(authority.error);
  const { recipient, audience } = authority;
  if (!recipient.fixturePhone) blockInvoiceAction("BINDING_UNVERIFIED");
  const [clock] = await tx.execute<{ now: Date }>(
    sql`select clock_timestamp() as now`,
  );
  const now = new Date(clock.now);
  if (input?.kind === "reminder_reply") {
    if (audience !== "customer") blockInvoiceAction("BINDING_UNVERIFIED");
    const consent = await fixtureAuthority(tx, event, "invoice_updates");
    const occurrence = await quotedReminder(tx, event, input.contextId);
    const invoice =
      occurrence &&
      (await loadInvoice(tx, event, recipient, { id: occurrence.invoiceId }));
    if (consent.error || !occurrence || !invoice)
      blockInvoiceAction("REMINDER_REPLY_UNPROVEN");
    const replyText =
      input.response === "reported_paid"
        ? "Your payment report was recorded for review. Your balance will be updated after the payment is verified."
        : "Your request for more time was recorded for review.";
    const turn = {
      workspaceId: event.workspaceId,
      recipientId: event.recipientId,
      eventId: event.id,
      invoiceId: invoice.id,
      revision: invoice.revision,
      reminderId: occurrence.id,
      report: input.response,
      subject: "reminder_reply",
      expiresAt: new Date(now.getTime() + turnLifetimeMs),
    } satisfies Omit<typeof invoiceTurns.$inferInsert, "contentDigest">;
    const [report] = await tx
      .insert(invoiceTurns)
      .values({ ...turn, contentDigest: invoiceTurnDigest(turn, replyText) })
      .onConflictDoNothing()
      .returning({ id: invoiceTurns.eventId });
    if (report) await queueFixtureReply(tx, event, { replyText });
    return;
  }
  if (input?.kind === "invoice_command") {
    if (audience !== "owner" && input.request.action !== "status")
      blockInvoiceAction("BINDING_UNVERIFIED");
    const context = await contextualInvoice(tx, event, input, now);
    const invoice = await loadInvoice(tx, event, recipient, {
      id: context?.invoiceId,
      number: input.number,
      allowDeleted: input.request.action === "restore",
    });
    if (
      !invoice ||
      (context?.revision != null && context.revision !== invoice.revision)
    )
      blockInvoiceAction("INVOICE_REFERENCE_UNAVAILABLE");
    if (input.request.action === "status") {
      if (
        audience === "customer" &&
        (!invoice.issuedAt ||
          !["open", "sent", "overdue", "partially_paid", "paid"].includes(
            invoice.financialStatus,
          ))
      )
        blockInvoiceAction("INVOICE_REFERENCE_UNAVAILABLE");
      const total = moneyString(moneyUnits(invoice.amount));
      const paid = moneyString(moneyUnits(invoice.amountPaid));
      await replyWithReference(
        tx,
        event,
        invoice,
        `Invoice ${invoice.invoiceNumber} is ${invoice.financialStatus.replaceAll("_", " ")}. Total ${invoice.currency} ${total}, paid ${invoice.currency} ${paid}.`,
        now,
      );
      return;
    }
    const preview = await prepareInvoiceChange(
      tx,
      {
        invoice,
        recipientId: event.recipientId,
        phone: recipient.fixturePhone,
        eventId: event.id,
        now,
        accountingEnabled,
      },
      input.request,
    );
    await replyWithReference(tx, event, invoice, preview, now, input.request);
    return;
  }

  if (input?.kind !== "invoice_decision" || audience !== "owner")
    blockInvoiceAction("BINDING_UNVERIFIED");
  const quoted = await quotedInvoiceTurn(tx, event, input.contextId);
  if (
    !quoted ||
    !quoted.turn.request ||
    quoted.turn.subject !== "proposal" ||
    quoted.turn.decidedBy ||
    quoted.turn.expiresAt <= now
  )
    blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
  const [newer] = await tx
    .select({ id: inbox.id })
    .from(inbox)
    .leftJoin(invoiceTurns, eq(invoiceTurns.eventId, inbox.id))
    .where(
      and(
        eq(inbox.workspaceId, event.workspaceId),
        eq(inbox.recipientId, event.recipientId),
        sql`(${inbox.createdAt},${inbox.id}) > ${inboxPosition(quoted.turn.eventId)}`,
        sql`(${inbox.createdAt},${inbox.id}) < ${inboxPosition(event.id)}`,
        or(
          eq(inbox.kind, "invoice_review"),
          eq(invoiceTurns.subject, "proposal"),
        ),
      ),
    )
    .limit(1);
  if (newer) blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
  const invoice = await loadInvoice(tx, event, recipient, {
    id: quoted.turn.invoiceId,
    allowDeleted: quoted.turn.request.action === "restore",
  });
  if (!invoice || invoice.revision !== quoted.turn.revision)
    blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
  const key = {
    workspaceId: event.workspaceId,
    recipientId: event.recipientId,
    key: quoted.turn.eventId,
  };
  const current = await fixtureServiceReply(tx, key);
  if (!current || current.frame !== quoted.job.frame || !current.inWindow)
    blockInvoiceAction("INVOICE_PROPOSAL_CHANGED");
  await admitFixtureFrame(
    tx,
    key,
    recipient.fixturePhone,
    current.frame,
    "owner",
  );
  const reply = await decideInvoiceChange(
    tx,
    {
      invoice,
      recipientId: event.recipientId,
      phone: recipient.fixturePhone,
      eventId: event.id,
      now,
      accountingEnabled,
    },
    quoted.turn.request,
    {
      sourceId: quoted.turn.eventId,
      accepted: input.accepted,
      confirmation: input.confirmation,
      preview: current.body!,
    },
  );
  await tx
    .update(invoiceTurns)
    .set({ decidedBy: event.id })
    .where(eq(invoiceTurns.eventId, quoted.turn.eventId));
  await queueFixtureReply(tx, event, { replyText: reply });
}

export async function applyInvoiceCommand(
  tx: WorkerTx,
  event: Event,
  accountingEnabled: boolean,
) {
  try {
    // An expected denial must unwind any staged proposal before a generic
    // reply is written. Unexpected failures leave the inbound event queued.
    await tx.transaction((savepoint) =>
      processCommand(savepoint, event, accountingEnabled),
    );
    return null;
  } catch (error) {
    if (
      !(error instanceof AppError) &&
      !(
        error instanceof Error &&
        "code" in error &&
        error.code === "PRIVATE_PAYLOAD_BLOCKED"
      )
    )
      throw error;
    if (
      error instanceof AppError &&
      error.code !== "BINDING_UNVERIFIED" &&
      !error.code.startsWith("CONSENT")
    )
      await queueFixtureReply(tx, event, {
        replyText: fixtureInvoiceActionUnavailable,
      });
    return error instanceof AppError ? error.code : "PRIVATE_PAYLOAD_BLOCKED";
  }
}
