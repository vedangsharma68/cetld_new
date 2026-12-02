import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { invoices } from "@/server/db/schema/invoices";
import type { WorkerDb, WorkerTx } from "./db";
import { outbox, recipients, reminders } from "./schema";

export function reminderStateError(facts: {
  eligible: boolean;
  revisionMatches: boolean;
  epochMatches: boolean;
  scheduleMatches: boolean;
}) {
  if (!facts.eligible) return "REMINDER_INELIGIBLE";
  if (!facts.revisionMatches || !facts.epochMatches || !facts.scheduleMatches)
    return "REMINDER_STALE";
  return null;
}

async function invoiceError(
  tx: WorkerTx,
  occurrence: typeof reminders.$inferSelect,
) {
  const [current] = await tx
    .select({
      // PostgreSQL compares amounts and timestamps using their full precision.
      eligible: sql<boolean>`coalesce(
      ${invoices.deletedAt} is null and ${invoices.followupState} = 'scheduled'
      and ${invoices.financialStatus} in ('sent','overdue','open','partially_paid')
      and ${invoices.amountPaid} < ${invoices.amount}
      and ${invoices.dueDate} is not null
      and ${invoices.metadata}->>'invoice_direction' = 'receivable'
      and ${invoices.lifecycleRiskVerified}
      and ${invoices.externalProvider} is null and ${invoices.externalInvoiceId} is null
      and ${invoices.customerId} = (select ${recipients.customerId} from ${recipients}
        where ${recipients.workspaceId} = ${occurrence.workspaceId} and ${recipients.id} = ${occurrence.recipientId})
      and ${invoices.nextFollowUpAt} <= clock_timestamp(), false)`,
      revisionMatches: sql<boolean>`${invoices.revision} = ${occurrence.revision}`,
      epochMatches: sql<boolean>`${invoices.automationVersion} = ${occurrence.epoch}`,
      scheduleMatches: sql<boolean>`coalesce(${invoices.nextFollowUpAt} = (
      select ${reminders.scheduledFor} from ${reminders} where ${reminders.id} = ${occurrence.id}
    ), false)`,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, occurrence.workspaceId),
        eq(invoices.id, occurrence.invoiceId),
      ),
    )
    // A share lock conflicts with ordinary payment, cancellation and invoice
    // updates. Hold it through the fake receipt commit.
    .for("share");

  return current ? reminderStateError(current) : "REMINDER_INELIGIBLE";
}

export async function scheduleOne(db: WorkerDb) {
  return db.transaction(async (tx) => {
    const [occurrence] = await tx
      .select()
      .from(reminders)
      .where(
        and(
          eq(reminders.state, "pending"),
          lte(reminders.scheduledFor, sql`clock_timestamp()`),
        ),
      )
      .orderBy(asc(reminders.scheduledFor), asc(reminders.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!occurrence) return "idle";
    const error = await invoiceError(tx, occurrence);
    if (error) {
      await finishReminder(tx, occurrence.id, "blocked", error);
      return "blocked";
    }
    await tx.insert(outbox).values({
      kind: "reminder",
      key: occurrence.id,
      reminderId: occurrence.id,
      workspaceId: occurrence.workspaceId,
      recipientId: occurrence.recipientId,
    });
    await tx
      .update(reminders)
      .set({ state: "queued" })
      .where(eq(reminders.id, occurrence.id));
    return "queued";
  });
}

export async function checkReminderForDispatch(
  tx: WorkerTx,
  job: typeof outbox.$inferSelect,
) {
  if (!job.reminderId) return "REMINDER_INVALID_CLAIM";
  const [occurrence] = await tx
    .select()
    .from(reminders)
    .where(
      and(
        eq(reminders.workspaceId, job.workspaceId),
        eq(reminders.id, job.reminderId),
      ),
    )
    .for("update");
  if (
    !occurrence ||
    occurrence.state !== "queued" ||
    occurrence.recipientId !== job.recipientId
  )
    return "REMINDER_INVALID_CLAIM";
  return invoiceError(tx, occurrence);
}

export async function finishReminder(
  tx: WorkerTx,
  id: string,
  state: "sent" | "blocked" | "failed",
  errorCode: string | null,
) {
  await tx
    .update(reminders)
    .set({ state, errorCode })
    .where(
      and(
        eq(reminders.id, id),
        sql`${reminders.state} in ('pending','queued')`,
      ),
    );
}
