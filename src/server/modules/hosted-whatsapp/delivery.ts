import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import {
  invoices,
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
} from "@/server/db/schema";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import { prepareWhatsAppDispatch } from "../../../../automation/whatsapp/private-dispatch.mjs";
import { privateFieldKeys } from "../../../../ai/private-value-matcher.mjs";
import { hostedConsentProof } from "./consent";
import { fixtureCustomerInvoiceNumber } from "../workers/customer-status";
import {
  currentWhatsAppRecipient,
  lockWhatsAppPhone,
  type HostedTx,
} from "./scope";

type Account = typeof whatsappAccounts.$inferSelect;
type Event = typeof whatsappEvents.$inferSelect;
type Delivery = typeof whatsappDeliveries.$inferSelect;
const serviceWindow = 24 * 60 * 60_000;
const customerStatuses = [
  "open",
  "sent",
  "overdue",
  "partially_paid",
  "paid",
] as const;
const maxAttempts = 4;
const providerId = /^[A-Za-z0-9_.=+/-]{1,256}$/;
const strength = { sent: 1, failed: 2, delivered: 3, read: 4 } as const;

export const hostedFrameDigest = (frame: string) =>
  createHash("sha256").update(frame).digest("hex");

export function activeServiceWindow(account: Account, event: Event, now: Date) {
  return (
    event.providerTimestamp &&
    event.providerTimestamp > new Date(now.valueOf() - serviceWindow) &&
    event.providerTimestamp >= account.intakeSince &&
    event.providerTimestamp <= now &&
    event.receivedAt >= event.providerTimestamp &&
    event.receivedAt <= now
  );
}

export async function authorizedHostedService(
  tx: HostedTx,
  account: Account,
  event: Event,
) {
  if (!event.recipientId) return null;
  const [clock] = await tx.execute<{ now: Date | string }>(
    sql`select clock_timestamp() as now`,
  );
  if (
    !account.intakeEnabled ||
    !activeServiceWindow(account, event, new Date(clock.now))
  )
    return null;

  const recipient = await currentWhatsAppRecipient(
    tx,
    account.id,
    account.workspaceId,
    event.phone,
  );
  if (
    !recipient ||
    recipient.id !== event.recipientId ||
    !event.providerTimestamp
  )
    return null;
  const consentEventId = await hostedConsentProof(
    tx,
    account,
    recipient,
    "service",
    {
      providerTimestamp: event.providerTimestamp,
      receivedAt: event.receivedAt,
    },
  );
  return consentEventId ? { ...recipient, consentEventId } : null;
}

async function liveCustomerStatus(
  tx: HostedTx,
  account: Account,
  event: Event,
) {
  const text = event.payload.message_text;
  const number =
    typeof text === "string" && event.payload.message_type === "text"
      ? fixtureCustomerInvoiceNumber(text.trim())
      : null;
  if (!number) return null;
  const recipient = await authorizedHostedService(tx, account, event);
  if (!recipient?.customerId) return null;

  const [invoice] = await tx
    .select({
      id: invoices.id,
      number: invoices.invoiceNumber,
      total: invoices.amount,
      paid: invoices.amountPaid,
      currency: invoices.currency,
      status: invoices.financialStatus,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, account.workspaceId),
        eq(invoices.customerId, recipient.customerId),
        eq(invoices.invoiceNumber, number),
        isNull(invoices.deletedAt),
        isNotNull(invoices.issuedAt),
        inArray(invoices.financialStatus, customerStatuses),
      ),
    )
    .for("share");
  if (!invoice || !/^[A-Z]{3}$/.test(invoice.currency)) return null;

  const total = moneyString(moneyUnits(invoice.total));
  const paid = moneyString(moneyUnits(invoice.paid));
  const body = `Invoice ${invoice.number} is ${invoice.status.replaceAll("_", " ")}. Total ${invoice.currency} ${total}. Paid ${invoice.currency} ${paid}.`;
  const payload = {
    messaging_product: "whatsapp",
    to: recipient.phone.slice(1),
    type: "text",
    text: { body, preview_url: false },
  };
  if (
    !(await admitHostedFrame(
      tx,
      account,
      recipient.phone,
      payload,
      "customer",
      [invoice.number, total, paid],
      invoice.id,
    ))
  )
    return null;
  return {
    invoiceId: invoice.id,
    recipientId: recipient.id,
    consentEventId: recipient.consentEventId,
    frame: JSON.stringify(payload),
  };
}
export async function admitHostedFrame(
  tx: HostedTx,
  account: Account,
  phone: string,
  payload: Record<string, unknown>,
  audience: "customer" | "owner",
  authorizedFields: string[],
  ownedInvoiceId?: string,
) {
  const facts = authorizedFields.flatMap(privateFieldKeys);
  const owned = new Set(facts);
  const scanLimit = 1_000;
  const others = await tx
    .select({
      workspaceId: invoices.workspaceId,
      number: invoices.invoiceNumber,
      total: invoices.amount,
      paid: invoices.amountPaid,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
    })
    .from(invoices)
    .where(ownedInvoiceId ? ne(invoices.id, ownedInvoiceId) : undefined)
    .limit(scanLimit + 1);
  // An incomplete snapshot cannot certify a frame.
  if (others.length > scanLimit) return null;
  const terms = new Set<string>();
  const localTerms = new Set<string>();
  for (const other of others) {
    for (const value of [
      other.number,
      other.total,
      other.paid,
      other.issueDate,
      other.dueDate,
    ]) {
      if (value === null) continue;
      const keys = privateFieldKeys(value);
      const canonical = keys.slice(1);
      if (canonical.length && canonical.every((key) => owned.has(key)))
        continue;
      for (const key of keys) {
        if (owned.has(key)) continue;
        terms.add(key);
        if (other.workspaceId === account.workspaceId) localTerms.add(key);
      }
    }
  }
  const admit = await prepareWhatsAppDispatch({
    workspaceId: account.workspaceId,
    phone,
    supabase: {
      async rpc(name, args) {
        if (
          name !== "whatsapp_dispatch_privacy_snapshot" ||
          args.p_workspace_id !== account.workspaceId ||
          args.p_phone !== phone
        )
          return { data: null };
        return {
          data: {
            terms: [...terms],
            localTerms: [...localTerms],
            files: [],
            values: facts.filter((key) => key.startsWith("number:")),
            identifiers: facts.filter((key) => key.startsWith("identifier:")),
          },
        };
      },
    },
  });
  try {
    admit(payload, { audience });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "PRIVATE_PAYLOAD_BLOCKED" &&
      !("retryable" in error && error.retryable)
    )
      return null;
    throw error;
  }
  return true;
}

export function hostedPayload(phone: string, content: Record<string, unknown>) {
  return { messaging_product: "whatsapp", to: phone.slice(1), ...content };
}

export async function insertHostedReply(
  tx: HostedTx,
  event: Event,
  frame: string,
  consentEventId: string,
  invoiceId?: string,
) {
  if (!event.recipientId) return false;
  await tx
    .insert(whatsappDeliveries)
    .values({
      workspaceId: event.workspaceId,
      accountId: event.accountId,
      recipientId: event.recipientId,
      sourceEventId: event.id,
      consentEventId,
      invoiceId,
      kind: "reply",
      frame,
      frameDigest: hostedFrameDigest(frame),
      admissionRevision: expectedAdmissionRevision,
    })
    .onConflictDoNothing({
      target: [whatsappDeliveries.accountId, whatsappDeliveries.sourceEventId],
    });
  return true;
}

export async function stageHostedStatusReply(
  tx: HostedTx,
  account: Account,
  event: Event,
) {
  if (
    event.accountId !== account.id ||
    event.workspaceId !== account.workspaceId ||
    event.kind !== "message" ||
    event.state !== "processing"
  )
    return false;
  await lockWhatsAppPhone(tx, account.id, event.phone);
  const reply = await liveCustomerStatus(tx, account, event);
  if (!reply) return false;
  return insertHostedReply(
    tx,
    event,
    reply.frame,
    reply.consentEventId,
    reply.invoiceId,
  );
}

// Preview the exact frame against the live authorization before any future
// transport can claim it. This release provides no outbound claim or sender.
export async function hostedReplyCanDispatch(
  tx: HostedTx,
  account: Account,
  job: Delivery,
  event: Event,
) {
  if (
    job.kind !== "reply" ||
    job.state !== "queued" ||
    job.admissionRevision !== expectedAdmissionRevision ||
    event.id !== job.sourceEventId ||
    job.accountId !== account.id ||
    job.workspaceId !== account.workspaceId ||
    event.accountId !== account.id ||
    event.workspaceId !== account.workspaceId ||
    event.kind !== "message" ||
    event.state !== "applied"
  )
    return false;
  const [activeAccount] = await tx
    .select()
    .from(whatsappAccounts)
    .where(
      and(
        eq(whatsappAccounts.id, account.id),
        eq(whatsappAccounts.workspaceId, account.workspaceId),
        eq(whatsappAccounts.intakeEnabled, true),
      ),
    )
    .for("share");
  if (!activeAccount) return false;
  await lockWhatsAppPhone(tx, account.id, event.phone);
  const reply = await liveCustomerStatus(tx, activeAccount, event);
  if (!reply) return false;
  const [currentJob] = await tx
    .select()
    .from(whatsappDeliveries)
    .where(
      and(
        eq(whatsappDeliveries.id, job.id),
        eq(whatsappDeliveries.accountId, activeAccount.id),
        eq(whatsappDeliveries.workspaceId, activeAccount.workspaceId),
        eq(whatsappDeliveries.state, "queued"),
        sql`${whatsappDeliveries.availableAt} <= clock_timestamp()`,
      ),
    )
    .for("share");
  return Boolean(
    currentJob &&
    currentJob.sourceEventId === event.id &&
    currentJob.admissionRevision === expectedAdmissionRevision &&
    reply.recipientId === currentJob.recipientId &&
    reply.consentEventId === currentJob.consentEventId &&
    reply.invoiceId === currentJob.invoiceId &&
    reply.frame === currentJob.frame &&
    reply.frame === job.frame &&
    hostedFrameDigest(reply.frame) === currentJob.frameDigest,
  );
}

async function lockDelivery(
  tx: HostedTx,
  workspaceId: string,
  id: string,
  lockRecipient = false,
) {
  const scope = and(
    eq(whatsappDeliveries.workspaceId, workspaceId),
    eq(whatsappDeliveries.id, id),
  );
  const [target] = await tx
    .select({
      invoiceId: whatsappDeliveries.invoiceId,
      accountId: whatsappDeliveries.accountId,
      phone: whatsappRecipients.phone,
    })
    .from(whatsappDeliveries)
    .innerJoin(
      whatsappRecipients,
      eq(whatsappDeliveries.recipientId, whatsappRecipients.id),
    )
    .where(scope);
  if (!target) return null;
  if (lockRecipient)
    await lockWhatsAppPhone(tx, target.accountId, target.phone);
  if (target.invoiceId) {
    // Lifecycle actions lock this invoice before they read delivery risk.
    await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(
          eq(invoices.workspaceId, workspaceId),
          eq(invoices.id, target.invoiceId),
        ),
      )
      .for("share");
  }
  const [job] = await tx
    .select()
    .from(whatsappDeliveries)
    .where(scope)
    .for("update");
  return job ?? null;
}

type Outcome =
  | { kind: "proven_unsent" | "ambiguous" }
  | {
      kind: "accepted";
      providerMessageId: string;
    };

export async function recordHostedDeliveryOutcome(
  tx: HostedTx,
  workspaceId: string,
  id: string,
  attemptToken: string,
  outcome: Outcome,
) {
  const job = await lockDelivery(
    tx,
    workspaceId,
    id,
    outcome.kind === "proven_unsent",
  );
  if (
    !job ||
    job.attemptToken !== attemptToken ||
    (job.state !== "handoff" &&
      (job.state !== "ambiguous" || outcome.kind !== "accepted"))
  )
    return false;
  const target = and(
    eq(whatsappDeliveries.id, id),
    eq(whatsappDeliveries.workspaceId, workspaceId),
  );
  if (outcome.kind === "accepted") {
    if (!providerId.test(outcome.providerMessageId)) return false;
    await tx
      .update(whatsappDeliveries)
      .set({
        state: "accepted",
        leaseUntil: null,
        providerMessageId: outcome.providerMessageId,
        acceptedAt: sql`clock_timestamp()`,
      })
      .where(target);
  } else if (outcome.kind === "ambiguous") {
    await tx
      .update(whatsappDeliveries)
      .set({ state: "ambiguous", leaseUntil: null })
      .where(target);
  } else {
    const [allowed] = await tx
      .select({ recipient: whatsappRecipients, account: whatsappAccounts })
      .from(whatsappRecipients)
      .innerJoin(
        whatsappAccounts,
        eq(whatsappRecipients.accountId, whatsappAccounts.id),
      )
      .leftJoin(invoices, sql`${invoices.id} = ${job.invoiceId}`)
      .where(
        and(
          eq(whatsappRecipients.id, job.recipientId),
          eq(whatsappAccounts.intakeEnabled, true),
          isNull(invoices.deletedAt),
        ),
      );
    const [clock] = await tx.execute<{ now: Date | string }>(
      sql`select clock_timestamp() as now`,
    );
    const time = new Date(clock.now);
    const consent =
      allowed &&
      job.consentEventId &&
      (await hostedConsentProof(
        tx,
        allowed.account,
        allowed.recipient,
        job.kind === "reminder" ? "reminder" : "service",
        { providerTimestamp: time, receivedAt: time },
        job.consentEventId,
      ));
    const next = !consent
      ? "blocked"
      : job.attempts < maxAttempts
        ? "queued"
        : "failed";
    await tx
      .update(whatsappDeliveries)
      .set({
        state: next,
        attemptToken: null,
        leaseUntil: null,
        availableAt: sql`clock_timestamp() + ${30 * 2 ** Math.max(0, job.attempts - 1)} * interval '1 second'`,
      })
      .where(target);
  }
  return true;
}

export async function applyHostedDeliveryStatus(tx: HostedTx, event: Event) {
  if (event.kind !== "status" || !Object.hasOwn(strength, event.status))
    return false;
  const [matched] = await tx
    .select({ id: whatsappDeliveries.id })
    .from(whatsappDeliveries)
    .where(
      and(
        eq(whatsappDeliveries.accountId, event.accountId),
        eq(whatsappDeliveries.workspaceId, event.workspaceId),
        eq(whatsappDeliveries.providerMessageId, event.providerId),
      ),
    );
  if (!matched) return false;
  const job = await lockDelivery(tx, event.workspaceId, matched.id);
  if (
    !job?.acceptedAt ||
    job.providerMessageId !== event.providerId ||
    hostedFrameDigest(job.frame) !== job.frameDigest
  )
    return false;
  const [recipient] = await tx
    .select({ phone: whatsappRecipients.phone })
    .from(whatsappRecipients)
    .where(eq(whatsappRecipients.id, job.recipientId));
  if (recipient?.phone !== event.phone) return false;

  const next = event.status as keyof typeof strength;
  const current =
    job.state === "accepted"
      ? strength.sent
      : (strength[job.state as keyof typeof strength] ?? 0);
  if (next !== "sent" && strength[next] > current) {
    await tx
      .update(whatsappDeliveries)
      .set({ state: next })
      .where(eq(whatsappDeliveries.id, job.id));
  }
  return true;
}

export async function hostedDeliveryRisk(
  tx: HostedTx,
  workspaceId: string,
  invoiceId: string,
) {
  const [risk] = await tx
    .select({
      activeDispatch: sql<boolean>`coalesce(bool_or(${whatsappDeliveries.state} in ('handoff','ambiguous')),false)`,
      hadSentReminder: sql<boolean>`coalesce(bool_or(${whatsappDeliveries.acceptedAt} is not null),false)`,
    })
    .from(whatsappDeliveries)
    .where(
      and(
        eq(whatsappDeliveries.workspaceId, workspaceId),
        eq(whatsappDeliveries.invoiceId, invoiceId),
      ),
    );
  return risk;
}

export async function blockQueuedHostedDeliveries(
  tx: HostedTx,
  workspaceId: string,
  invoiceId: string,
) {
  await tx
    .update(whatsappDeliveries)
    .set({ state: "blocked" })
    .where(
      and(
        eq(whatsappDeliveries.workspaceId, workspaceId),
        eq(whatsappDeliveries.invoiceId, invoiceId),
        eq(whatsappDeliveries.state, "queued"),
      ),
    );
}
