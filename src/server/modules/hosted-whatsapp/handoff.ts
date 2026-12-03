import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, lte, sql } from "drizzle-orm";
import {
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
  whatsappReminderApprovals,
} from "@/server/db/schema";
import type { db } from "@/server/db/client";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import type { HostedWorkerConfig } from "./config";
import {
  hostedClock,
  hostedLanes,
  hostedWorkerControl,
  type HostedLanes,
} from "./control";
import {
  hostedFrameDigest,
  liveCustomerStatus,
  maxHostedDeliveryAttempts,
} from "./delivery";
import { currentHostedOwnerReply } from "./owner-review";
import { hostedReminderIntent } from "./reminders";
import { lockWhatsAppPhone, type HostedTx } from "./scope";

type Job = typeof whatsappDeliveries.$inferSelect;
type Account = typeof whatsappAccounts.$inferSelect;
const handoffLeaseMs = 40_000;

async function rebuildIntent(
  tx: HostedTx,
  account: Account,
  job: Job,
  lanes: HostedLanes,
  secret: string,
) {
  if (job.kind === "reminder") {
    if (!lanes.reminders || !job.reminderApprovalId || !job.invoiceId)
      return null;
    const [approval] = await tx
      .select()
      .from(whatsappReminderApprovals)
      .where(
        and(
          eq(whatsappReminderApprovals.id, job.reminderApprovalId),
          eq(whatsappReminderApprovals.accountId, account.id),
          eq(whatsappReminderApprovals.workspaceId, job.workspaceId),
          eq(whatsappReminderApprovals.recipientId, job.recipientId),
          eq(whatsappReminderApprovals.invoiceId, job.invoiceId),
          eq(whatsappReminderApprovals.state, "queued"),
        ),
      )
      .for("share");
    if (!approval) return null;
    const intent = await hostedReminderIntent(tx, account, approval);
    return (
      intent && {
        ...intent,
        recipientId: approval.recipientId,
        invoiceId: approval.invoiceId,
      }
    );
  }

  if (!job.sourceEventId) return null;
  const [event] = await tx
    .select()
    .from(whatsappEvents)
    .where(
      and(
        eq(whatsappEvents.id, job.sourceEventId),
        eq(whatsappEvents.accountId, account.id),
        eq(whatsappEvents.workspaceId, job.workspaceId),
        eq(whatsappEvents.recipientId, job.recipientId),
        eq(whatsappEvents.kind, "message"),
        eq(whatsappEvents.state, "applied"),
      ),
    );
  if (!event || !(event.ownerReview ? lanes.owner : lanes.service)) return null;
  await lockWhatsAppPhone(tx, account.id, event.phone);
  return event.ownerReview
    ? currentHostedOwnerReply(tx, account, event, secret)
    : liveCustomerStatus(tx, account, event);
}

// Internal ledger boundary. The hosted worker has no enabled transport and
// this transaction performs no network I/O.
export async function reserveHostedDelivery(
  database: Pick<typeof db, "transaction">,
  config: HostedWorkerConfig,
  workspaceId: string,
  deliveryId: string,
) {
  return database.transaction(async (tx) => {
    const lanes = hostedLanes(config, await hostedWorkerControl(tx));
    if (!lanes.worker) return null;

    const scope = and(
      eq(whatsappDeliveries.id, deliveryId),
      eq(whatsappDeliveries.workspaceId, workspaceId),
      eq(whatsappDeliveries.state, "queued"),
      eq(whatsappDeliveries.admissionRevision, expectedAdmissionRevision),
      lte(whatsappDeliveries.availableAt, sql`clock_timestamp()`),
    );
    const [job] = await tx.select().from(whatsappDeliveries).where(scope);
    if (!job?.consentEventId || job.attempts >= maxHostedDeliveryAttempts)
      return null;
    const [account] = await tx
      .select()
      .from(whatsappAccounts)
      .where(
        and(
          eq(whatsappAccounts.id, job.accountId),
          eq(whatsappAccounts.workspaceId, workspaceId),
          eq(whatsappAccounts.intakeEnabled, true),
        ),
      )
      .for("share");
    if (!account) return null;

    // Rebuild under the account, recipient and invoice locks before locking
    // the delivery. STOP and invoice mutations use the same ordered fences.
    const intent = await rebuildIntent(
      tx,
      account,
      job,
      lanes,
      config.appSecret,
    );
    if (
      !intent ||
      intent.recipientId !== job.recipientId ||
      intent.invoiceId !== job.invoiceId ||
      intent.consentEventId !== job.consentEventId ||
      intent.frame !== job.frame ||
      hostedFrameDigest(intent.frame) !== job.frameDigest
    )
      return null;
    const now = await hostedClock(tx);
    const [reserved] = await tx
      .update(whatsappDeliveries)
      .set({
        state: "handoff",
        attemptToken: randomUUID(),
        attempts: job.attempts + 1,
        leaseUntil: new Date(now.getTime() + handoffLeaseMs),
      })
      .where(
        and(
          scope,
          eq(whatsappDeliveries.accountId, job.accountId),
          eq(whatsappDeliveries.recipientId, job.recipientId),
          eq(whatsappDeliveries.consentEventId, job.consentEventId),
          eq(whatsappDeliveries.frame, job.frame),
          eq(whatsappDeliveries.frameDigest, job.frameDigest),
          eq(whatsappDeliveries.attempts, job.attempts),
          eq(whatsappDeliveries.kind, job.kind),
          sql`${whatsappDeliveries.invoiceId} is not distinct from ${job.invoiceId}::uuid`,
          sql`${whatsappDeliveries.sourceEventId} is not distinct from ${job.sourceEventId}::uuid`,
          sql`${whatsappDeliveries.reminderApprovalId} is not distinct from ${job.reminderApprovalId}::uuid`,
        ),
      )
      .returning();
    return reserved ?? null;
  });
}
