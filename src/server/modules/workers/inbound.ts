import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { WorkerDb, WorkerTx } from "./db";
import { inbox, outbox, receipts, recipients } from "./schema";

const clock = sql`clock_timestamp()`;
type Event = Pick<
  typeof inbox.$inferInsert,
  "workspaceId" | "recipientId" | "key"
> &
  (
    | { kind: "delivery_observed"; outboxId: string }
    | { kind: "opt_out" | "ping" | "unsupported"; outboxId?: never }
  );

async function revoke(
  tx: WorkerTx,
  event: Pick<Event, "workspaceId" | "recipientId">,
) {
  await tx
    .update(recipients)
    .set({ revokedAt: clock })
    .where(
      and(
        eq(recipients.workspaceId, event.workspaceId),
        eq(recipients.id, event.recipientId),
        isNull(recipients.revokedAt),
      ),
    );
}

export async function enqueueInbound(tx: WorkerTx, event: Event) {
  const [inserted] = await tx
    .insert(inbox)
    .values(event)
    .onConflictDoNothing({ target: [inbox.workspaceId, inbox.key] })
    .returning({ id: inbox.id });
  if (inserted) {
    // Preserve the legacy ordering: persist revocation before acknowledging
    // an opt-out. A drain can run later without opening a send window.
    if (event.kind === "opt_out") await revoke(tx, event);
    return inserted.id;
  }
  const [existing] = await tx
    .select()
    .from(inbox)
    .where(
      and(eq(inbox.workspaceId, event.workspaceId), eq(inbox.key, event.key)),
    );
  if (
    !existing ||
    existing.recipientId !== event.recipientId ||
    existing.kind !== event.kind ||
    existing.outboxId !== (event.outboxId ?? null)
  )
    throw new Error("INBOUND_IDEMPOTENCY_CONFLICT");
  return existing.id;
}

async function observeDelivery(tx: WorkerTx, event: typeof inbox.$inferSelect) {
  if (!event.outboxId) return false;
  const [job] = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.id, event.outboxId),
        eq(outbox.workspaceId, event.workspaceId),
        eq(outbox.recipientId, event.recipientId),
        eq(outbox.state, "sent"),
      ),
    );
  if (!job) return false;

  const [receipt] = await tx
    .update(receipts)
    .set({
      observedAt: sql`coalesce(${receipts.observedAt}, clock_timestamp())`,
    })
    .where(eq(receipts.outboxId, job.id))
    .returning({ id: receipts.outboxId });
  return Boolean(receipt);
}

export async function processInboundOne(db: WorkerDb) {
  return db.transaction(async (tx) => {
    const [event] = await tx
      .select()
      .from(inbox)
      .where(eq(inbox.state, "queued"))
      .orderBy(asc(inbox.createdAt), asc(inbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!event) return "idle";

    let errorCode: "UNSUPPORTED_EVENT" | "UNPROVEN_RECEIPT" | null = null;
    switch (event.kind) {
      case "opt_out":
        await revoke(tx, event);
        break;
      case "delivery_observed":
        if (!(await observeDelivery(tx, event))) errorCode = "UNPROVEN_RECEIPT";
        break;
      case "unsupported":
        errorCode = "UNSUPPORTED_EVENT";
        break;
      case "ping":
        break;
    }
    const state = errorCode ? "review" : "done";
    await tx
      .update(inbox)
      .set({ state, errorCode, finishedAt: clock })
      .where(eq(inbox.id, event.id));
    return state;
  });
}
