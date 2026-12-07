import "server-only";
import { and, asc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { invoices } from "@/server/db/schema/invoices";
import { customers, users, workspaceSettings } from "@/server/db/schema";
import { userIsNotBanned } from "@/server/lib/user-ban";
import {
  buildReminderTemplate,
  matchesApprovedReminderTemplate,
  selectInvoiceReminderTemplate,
} from "../../../../automation/whatsapp/reminder-templates.mjs";
import { isSupportedCurrency } from "../../../../currency-contract.mjs";
import { assertFixtureDelivery } from "./delivery-control";
import { fixtureFrame } from "./delivery-frame";
import type { WorkerDb, WorkerTx } from "./db";
import { outbox, recipients, reminders, type ReminderApproval } from "./schema";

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

type Occurrence = Pick<
  typeof reminders.$inferSelect,
  "workspaceId" | "invoiceId" | "recipientId"
>;

async function reminderFacts(tx: WorkerTx, occurrence: Occurrence) {
  const [facts] = await tx
    .select({
      business: workspaceSettings.businessName,
      customer: customers.name,
      number: invoices.invoiceNumber,
      phone: recipients.fixturePhone,
      balance: sql<string>`(${invoices.amount} - ${invoices.amountPaid})::numeric(18,2)::text`,
      dueDate: invoices.dueDate,
      currency: invoices.currency,
    })
    .from(invoices)
    .innerJoin(
      workspaceSettings,
      eq(workspaceSettings.workspaceId, invoices.workspaceId),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.workspaceId, invoices.workspaceId),
        eq(customers.id, invoices.customerId),
      ),
    )
    .innerJoin(
      recipients,
      and(
        eq(recipients.workspaceId, invoices.workspaceId),
        eq(recipients.customerId, customers.id),
        eq(recipients.id, occurrence.recipientId),
      ),
    )
    .where(
      and(
        eq(invoices.id, occurrence.invoiceId),
        isNotNull(invoices.issuedAt),
        eq(invoices.workspaceId, occurrence.workspaceId),
      ),
    )
    .for("share");
  if (
    !facts?.business ||
    !facts.dueDate ||
    !facts.phone ||
    !isSupportedCurrency(facts.currency)
  )
    return null;
  return {
    phone: facts.phone,
    parameters: [
      facts.customer,
      facts.business,
      facts.number,
      `${facts.currency} ${facts.balance}`,
      facts.dueDate,
    ],
  };
}

// Explicit fixture provisioning uses the shipped Utility catalog and freezes
// the reviewed values. The scheduler cannot create its own approval.
export async function planFixtureReminderApproval(
  tx: WorkerTx,
  occurrence: Occurrence,
): Promise<ReminderApproval> {
  const facts = await reminderFacts(tx, occurrence);
  const entry = selectInvoiceReminderTemplate();
  if (!facts || !entry)
    throw new Error("FIXTURE_REMINDER_APPROVAL_UNAVAILABLE");
  const { body } = buildReminderTemplate(entry, facts.parameters);
  return {
    revision: entry.revision,
    body,
    phone: facts.phone,
    parameters: facts.parameters,
    catalog: {
      found: true,
      language: entry.language,
      name: entry.name,
      status: entry.status,
      category: entry.category,
      components: [{ type: "BODY", text: entry.body }],
    },
  };
}

async function approvedReminderFrame(
  tx: WorkerTx,
  occurrence: typeof reminders.$inferSelect,
) {
  const approval = occurrence.approval;
  const entry = selectInvoiceReminderTemplate();
  if (
    !approval ||
    !entry ||
    !Array.isArray(approval.parameters) ||
    approval.revision !== entry.revision ||
    !matchesApprovedReminderTemplate(approval.catalog, entry)
  )
    return null;
  const facts = await reminderFacts(tx, occurrence);
  if (
    !facts ||
    facts.phone !== approval.phone ||
    facts.parameters.length !== approval.parameters.length ||
    facts.parameters.some((value, i) => value !== approval.parameters[i])
  )
    return null;
  try {
    const rendered = buildReminderTemplate(entry, facts.parameters);
    return rendered.body === approval.body
      ? fixtureFrame(facts.phone, {
          type: "template",
          template: rendered.template,
        })
      : null;
  } catch {
    return null;
  }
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
      and ${invoices.issuedAt} is not null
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
    .innerJoin(users, eq(users.id, invoices.ownerId))
    .where(
      and(
        eq(invoices.workspaceId, occurrence.workspaceId),
        eq(invoices.id, occurrence.invoiceId),
        userIsNotBanned,
      ),
    )
    // A share lock conflicts with ordinary payment, cancellation and invoice
    // updates. Hold it through the fake receipt commit.
    .for("share");

  return current ? reminderStateError(current) : "REMINDER_INELIGIBLE";
}

export async function scheduleOne(db: WorkerDb) {
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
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
    const frame = await approvedReminderFrame(tx, occurrence);
    if (!frame) {
      await finishReminder(
        tx,
        occurrence.id,
        "blocked",
        "REMINDER_APPROVAL_CHANGED",
      );
      return "blocked";
    }
    await tx.insert(outbox).values({
      kind: "reminder",
      key: occurrence.id,
      reminderId: occurrence.id,
      workspaceId: occurrence.workspaceId,
      recipientId: occurrence.recipientId,
      frame,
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
  const error = await invoiceError(tx, occurrence);
  if (error) return error;
  const frame = await approvedReminderFrame(tx, occurrence);
  return frame && job.frame === frame ? null : "REMINDER_APPROVAL_CHANGED";
}

export async function finishReminder(
  tx: WorkerTx,
  id: string,
  state: "sent" | "blocked" | "failed" | "quarantined",
  errorCode: string | null,
) {
  await tx
    .update(reminders)
    .set({ state, errorCode })
    .where(
      and(
        eq(reminders.id, id),
        sql`${reminders.state} in ('pending','queued','quarantined','sent','failed')`,
      ),
    );
}
