import "server-only";
import { isNotNull, and, eq, isNull, or, sql } from "drizzle-orm";
import { invoices } from "@/server/db/schema";
import type { WorkerTx } from "./db";
import { fixtureContextId } from "./invoice-command";
import { frameDigest } from "./delivery-frame";
import { inbox, invoiceTurns, outbox, receipts, reminders } from "./schema";

type Scope = { workspaceId: string; recipientId: string };
export const turnLifetimeMs = 10 * 60_000;
export const fixtureInvoiceActionUnavailable =
  "I couldn't verify that invoice action. Start a fresh request for the exact invoice number.";
export type FixtureInvoice = typeof invoices.$inferSelect;
export const invoiceScope = (scope: {
  workspaceId: string;
  invoiceId: string;
}) =>
  and(
    eq(invoices.workspaceId, scope.workspaceId),
    eq(invoices.id, scope.invoiceId),
  );
export const inboxPosition = (eventId: string) =>
  sql`(select created_at, id from worker_fixture.inbox where id = ${eventId}::uuid)`;
type InvoiceTurnProof = Pick<
  typeof invoiceTurns.$inferSelect,
  | "eventId"
  | "workspaceId"
  | "recipientId"
  | "invoiceId"
  | "revision"
  | "subject"
> &
  Partial<
    Pick<typeof invoiceTurns.$inferSelect, "request" | "reminderId" | "report">
  >;

export const invoiceTurnDigest = (turn: InvoiceTurnProof, body: string) =>
  frameDigest(
    JSON.stringify([
      turn.eventId,
      turn.workspaceId,
      turn.recipientId,
      turn.invoiceId,
      turn.revision,
      turn.subject,
      Object.entries(turn.request ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      turn.reminderId ?? null,
      turn.report ?? null,
      body,
    ]),
  );

export async function knownInvoiceReply(
  tx: WorkerTx,
  scope: Scope,
  contextId: string,
) {
  const id = fixtureContextId(contextId);
  if (!id) return false;
  const [row] = await tx
    .select({ id: invoiceTurns.eventId })
    .from(outbox)
    .innerJoin(
      invoiceTurns,
      and(
        eq(invoiceTurns.eventId, outbox.key),
        eq(invoiceTurns.workspaceId, outbox.workspaceId),
        eq(invoiceTurns.recipientId, outbox.recipientId),
      ),
    )
    .where(
      and(
        eq(outbox.workspaceId, scope.workspaceId),
        eq(outbox.recipientId, scope.recipientId),
        eq(outbox.id, id),
        eq(outbox.kind, "reply"),
      ),
    );
  return Boolean(row);
}

export async function quotedInvoiceTurn(
  tx: WorkerTx,
  event: Scope & { id: string },
  contextId?: string,
) {
  const id = fixtureContextId(contextId);
  if (!id) return null;
  const [row] = await tx
    .select({
      turn: invoiceTurns,
      job: outbox,
      proof: receipts.frameDigest,
      reply: inbox.replyText,
    })
    .from(outbox)
    .innerJoin(
      invoiceTurns,
      and(
        eq(invoiceTurns.eventId, outbox.key),
        eq(invoiceTurns.workspaceId, outbox.workspaceId),
        eq(invoiceTurns.recipientId, outbox.recipientId),
      ),
    )
    .innerJoin(inbox, eq(inbox.id, invoiceTurns.eventId))
    .innerJoin(receipts, eq(receipts.outboxId, outbox.id))
    .where(
      and(
        eq(outbox.workspaceId, event.workspaceId),
        eq(outbox.recipientId, event.recipientId),
        eq(outbox.id, id),
        eq(outbox.kind, "reply"),
        eq(outbox.state, "sent"),
        sql`(${inbox.createdAt},${inbox.id}) < ${inboxPosition(event.id)}`,
        or(
          isNull(receipts.deliveryStatus),
          sql`${receipts.deliveryStatus} <> 'failed'`,
        ),
      ),
    )
    .for("share");
  return row?.job.frame &&
    row.proof === frameDigest(row.job.frame) &&
    row.reply &&
    invoiceTurnDigest(row.turn, row.reply) === row.turn.contentDigest
    ? row
    : null;
}

export async function quotedReminder(
  tx: WorkerTx,
  scope: Scope,
  contextId: string,
) {
  const id = fixtureContextId(contextId);
  if (!id) return null;
  const [row] = await tx
    .select({
      occurrence: reminders,
      frame: outbox.frame,
      digest: receipts.frameDigest,
    })
    .from(outbox)
    .innerJoin(receipts, eq(receipts.outboxId, outbox.id))
    .innerJoin(
      reminders,
      and(
        eq(reminders.workspaceId, outbox.workspaceId),
        eq(reminders.recipientId, outbox.recipientId),
        eq(reminders.id, outbox.reminderId),
      ),
    )
    .where(
      and(
        eq(outbox.workspaceId, scope.workspaceId),
        eq(outbox.recipientId, scope.recipientId),
        eq(outbox.id, id),
        eq(outbox.kind, "reminder"),
        eq(outbox.state, "sent"),
        eq(reminders.state, "sent"),
        sql`${receipts.acceptedAt} > clock_timestamp() - interval '24 hours'`,
        or(
          isNull(receipts.deliveryStatus),
          sql`${receipts.deliveryStatus} <> 'failed'`,
        ),
      ),
    )
    .for("share");
  return row?.frame && frameDigest(row.frame) === row.digest
    ? row.occurrence
    : null;
}

export async function invoiceTurnStillCurrent(
  tx: WorkerTx,
  scope: Scope & { key: string },
  subject: { ownerId: string | null; customerId: string | null },
  body: string,
) {
  const [turn] = await tx
    .select()
    .from(invoiceTurns)
    .where(
      and(
        eq(invoiceTurns.eventId, scope.key),
        eq(invoiceTurns.workspaceId, scope.workspaceId),
        eq(invoiceTurns.recipientId, scope.recipientId),
      ),
    )
    .for("share");
  if (!turn) return body === fixtureInvoiceActionUnavailable;
  if (invoiceTurnDigest(turn, body) !== turn.contentDigest) return false;
  const [invoice] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        invoiceScope(turn),
        eq(invoices.revision, turn.revision),
        subject.ownerId
          ? eq(invoices.ownerId, subject.ownerId)
          : subject.customerId
            ? and(
                eq(invoices.customerId, subject.customerId),
                isNotNull(invoices.issuedAt),
              )
            : sql`false`,
        turn.request?.action === "restore"
          ? undefined
          : isNull(invoices.deletedAt),
        sql`${turn.expiresAt.toISOString()}::timestamptz > clock_timestamp()`,
      ),
    )
    .for("share");
  return Boolean(invoice);
}
