import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { WorkerTx } from "./db";
import { frameDigest } from "./delivery-frame";
import { finishReminder } from "./reminders";
import { inbox, outbox, receipts, type DeliveryStatus } from "./schema";

// Delivery/read prove acceptance even if a failed callback appeared earlier.
// A late sent or failed callback can never downgrade that stronger evidence.
const strength: Record<DeliveryStatus, number> = {
  sent: 1,
  failed: 2,
  delivered: 3,
  read: 4,
};

export async function observeFixtureDelivery(
  tx: WorkerTx,
  event: typeof inbox.$inferSelect,
) {
  if (!event.outboxId) return false;
  const [job] = await tx
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.id, event.outboxId),
        eq(outbox.workspaceId, event.workspaceId),
        eq(outbox.recipientId, event.recipientId),
        inArray(outbox.state, ["handoff", "quarantined", "sent", "failed"]),
      ),
    )
    .for("update");
  if (!job?.frame) return false;
  const [receipt] = await tx
    .select()
    .from(receipts)
    .where(eq(receipts.outboxId, job.id));
  // A callback cannot mint the independent simulated acceptance proof.
  if (!receipt || receipt.frameDigest !== frameDigest(job.frame)) return false;
  const observed = event.deliveryStatus ?? "delivered";
  if (
    receipt.deliveryStatus &&
    strength[receipt.deliveryStatus] >= strength[observed]
  )
    return true;

  await tx
    .update(receipts)
    .set({
      deliveryStatus: observed,
      observedAt: sql`coalesce(${receipts.observedAt}, clock_timestamp())`,
    })
    .where(eq(receipts.outboxId, job.id));
  const state = observed === "failed" ? "failed" : "sent";
  const errorCode = observed === "failed" ? "PROVIDER_FAILED" : null;
  await tx
    .update(outbox)
    .set({
      state,
      errorCode,
      leaseToken: null,
      leaseUntil: null,
      attempts: job.attempts + (job.state === "handoff" ? 1 : 0),
      finishedAt: sql`coalesce(${outbox.finishedAt}, clock_timestamp())`,
    })
    .where(eq(outbox.id, job.id));
  if (job.reminderId)
    await finishReminder(tx, job.reminderId, state, errorCode);
  return true;
}
