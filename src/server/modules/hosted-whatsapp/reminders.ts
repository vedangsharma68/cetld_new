import "server-only";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import {
  customers,
  invoices,
  users,
  workspaceMembers,
  workspaceSettings,
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
  whatsappReminderApprovals,
} from "@/server/db/schema";
import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";
import { isSupportedCurrency } from "../../../../currency-contract.mjs";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import {
  buildReminderTemplate,
  selectInvoiceReminderTemplate,
} from "../../../../automation/whatsapp/reminder-templates.mjs";
import {
  admitHostedFrame,
  authorizedHostedService,
  hostedFrameDigest,
  hostedPayload,
} from "./delivery";
import { hostedConsentProof } from "./consent";
import { hostedClock } from "./control";
import {
  currentWhatsAppRecipient,
  lockWhatsAppPhone,
  type HostedTx,
} from "./scope";

type Account = typeof whatsappAccounts.$inferSelect;
type Event = typeof whatsappEvents.$inferSelect;
type Approval = typeof whatsappReminderApprovals.$inferSelect;
const maximumLatenessMs = 24 * 60 * 60_000;

export async function hostedReminderIntent(
  tx: HostedTx,
  account: Account,
  approval: Approval,
) {
  const now = await hostedClock(tx);
  if (
    !account.intakeEnabled ||
    approval.accountId !== account.id ||
    approval.workspaceId !== account.workspaceId ||
    approval.scheduledFor > now ||
    now.valueOf() - approval.scheduledFor.valueOf() > maximumLatenessMs
  )
    return null;
  const template = selectInvoiceReminderTemplate();
  if (
    !template ||
    template.revision !== approval.catalogRevision ||
    !Array.isArray(approval.parameters) ||
    approval.parameters.length !== 5
  )
    return null;
  const phone = /^\+[1-9][0-9]{6,14}$/.test(approval.phone)
    ? approval.phone
    : null;
  if (!phone) return null;
  await lockWhatsAppPhone(tx, account.id, phone);
  const recipient = await currentWhatsAppRecipient(
    tx,
    account.id,
    account.workspaceId,
    phone,
  );
  if (
    !recipient?.customerId ||
    recipient.id !== approval.recipientId ||
    recipient.revokedAt
  )
    return null;
  const consentEventId = await hostedConsentProof(
    tx,
    account,
    recipient,
    "reminder",
    {
      providerTimestamp: approval.approvedAt,
      receivedAt: approval.approvedAt,
    },
  );
  if (!consentEventId) return null;
  const [facts] = await tx
    .select({
      invoice: invoices,
      business: workspaceSettings.businessName,
      customer: customers.name,
    })
    .from(invoices)
    .innerJoin(
      customers,
      and(
        eq(customers.id, invoices.customerId),
        eq(customers.workspaceId, invoices.workspaceId),
      ),
    )
    .innerJoin(
      workspaceSettings,
      eq(workspaceSettings.workspaceId, invoices.workspaceId),
    )
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, invoices.workspaceId),
        eq(workspaceMembers.userId, approval.ownerId),
        eq(workspaceMembers.role, "owner"),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, approval.ownerId),
        isNull(users.deletedAt),
        isNotNull(users.emailVerifiedAt),
        sql`(${users.bannedUntil} is null or ${users.bannedUntil} <= clock_timestamp())`,
      ),
    )
    .where(
      and(
        eq(invoices.id, approval.invoiceId),
        eq(invoices.workspaceId, account.workspaceId),
        eq(invoices.ownerId, approval.ownerId),
        eq(invoices.customerId, recipient.customerId),
        eq(invoices.revision, approval.invoiceRevision),
        eq(invoices.followupState, "scheduled"),
        eq(invoices.nextFollowUpAt, approval.scheduledFor),
        isNull(invoices.deletedAt),
        isNotNull(invoices.issuedAt),
        isNull(invoices.externalProvider),
        isNull(invoices.externalInvoiceId),
        inArray(invoices.financialStatus, [
          "sent",
          "open",
          "overdue",
          "partially_paid",
        ]),
        eq(invoices.lifecycleRiskVerified, true),
        sql`${invoices.metadata}->>'invoice_direction' = 'receivable'`,
      ),
    )
    .for("share");
  if (
    !facts ||
    String(facts.invoice.automationVersion) !== approval.automationVersion ||
    !facts.business ||
    !facts.invoice.dueDate ||
    !isSupportedCurrency(facts.invoice.currency)
  )
    return null;
  const remaining =
    moneyUnits(facts.invoice.amount) - moneyUnits(facts.invoice.amountPaid);
  if (remaining <= 0n) return null;
  const balance = moneyString(remaining);
  const parameters = [
    facts.customer,
    facts.business,
    facts.invoice.invoiceNumber,
    `${facts.invoice.currency} ${balance}`,
    facts.invoice.dueDate,
  ];
  if (JSON.stringify(parameters) !== JSON.stringify(approval.parameters))
    return null;
  let rendered;
  try {
    rendered = buildReminderTemplate(template, parameters);
  } catch {
    return null;
  }
  if (rendered.body !== approval.body) return null;
  const frame = hostedPayload(phone, {
    type: "template",
    template: rendered.template,
  });
  const result = await admitHostedFrame(
    tx,
    account,
    phone,
    frame,
    "customer",
    [...parameters, balance],
    facts.invoice.id,
  );
  return result ? { frame: JSON.stringify(frame), consentEventId } : null;
}

export async function stageOneHostedReminder(tx: HostedTx) {
  const [approval] = await tx
    .select()
    .from(whatsappReminderApprovals)
    .where(
      and(
        eq(whatsappReminderApprovals.state, "approved"),
        lte(whatsappReminderApprovals.scheduledFor, sql`clock_timestamp()`),
        exists(
          tx
            .select({ id: whatsappAccounts.id })
            .from(whatsappAccounts)
            .where(
              and(
                eq(whatsappAccounts.id, whatsappReminderApprovals.accountId),
                eq(
                  whatsappAccounts.workspaceId,
                  whatsappReminderApprovals.workspaceId,
                ),
                eq(whatsappAccounts.intakeEnabled, true),
              ),
            ),
        ),
      ),
    )
    .orderBy(
      asc(whatsappReminderApprovals.scheduledFor),
      asc(whatsappReminderApprovals.id),
    )
    .limit(1)
    .for("update", { skipLocked: true });
  if (!approval) return false;
  const [account] = await tx
    .select()
    .from(whatsappAccounts)
    .where(
      and(
        eq(whatsappAccounts.id, approval.accountId),
        eq(whatsappAccounts.workspaceId, approval.workspaceId),
      ),
    )
    .for("share");
  if (!account?.intakeEnabled) return false;
  const intent = await hostedReminderIntent(tx, account, approval);
  if (intent)
    await tx
      .insert(whatsappDeliveries)
      .values({
        workspaceId: approval.workspaceId,
        accountId: approval.accountId,
        recipientId: approval.recipientId,
        invoiceId: approval.invoiceId,
        reminderApprovalId: approval.id,
        kind: "reminder",
        ...intent,
        frameDigest: hostedFrameDigest(intent.frame),
        admissionRevision: expectedAdmissionRevision,
      })
      .onConflictDoNothing({ target: whatsappDeliveries.reminderApprovalId });
  await tx
    .update(whatsappReminderApprovals)
    .set({ state: intent ? "queued" : "blocked" })
    .where(eq(whatsappReminderApprovals.id, approval.id));
  return !!intent;
}

const reminderReports: Readonly<Record<string, string>> = {
  "i paid": "REMINDER_PAYMENT_REPORTED",
  "i need more time": "REMINDER_MORE_TIME_REPORTED",
};

export const hostedReminderResponsePredicate = sql<boolean>`coalesce(
  ${whatsappEvents.payload}->>'message_type' = 'text' and
  length(${whatsappEvents.payload}->>'reply_context_id') > 0 and
  regexp_replace(lower(btrim(${whatsappEvents.payload}->>'message_text')), '[.!]$', '') in
  (${sql.join(
    Object.keys(reminderReports).map((value) => sql`${value}`),
    sql`, `,
  )})
, false)`;

export function hostedReminderResponse(payload: Record<string, unknown>) {
  const {
    reply_context_id: context,
    message_text: text,
    message_type: type,
  } = payload;
  if (
    type !== "text" ||
    typeof context !== "string" ||
    !context ||
    typeof text !== "string"
  )
    return null;
  const phrase = text
    .replace(/^ +| +$/g, "")
    .toLowerCase()
    .replace(/[.!]$/, "");
  return Object.hasOwn(reminderReports, phrase)
    ? { context, report: reminderReports[phrase] }
    : null;
}

export async function recordHostedReminderResponse(
  tx: HostedTx,
  account: Account,
  event: Event,
) {
  const response = hostedReminderResponse(event.payload);
  if (!response) return null;
  const { context, report } = response;
  const recipient = await authorizedHostedService(tx, account, event);
  if (!recipient?.customerId) return null;
  const [matched] = await tx
    .select({ job: whatsappDeliveries })
    .from(whatsappDeliveries)
    .innerJoin(
      invoices,
      and(
        eq(invoices.workspaceId, whatsappDeliveries.workspaceId),
        eq(invoices.id, whatsappDeliveries.invoiceId),
      ),
    )
    .where(
      and(
        eq(whatsappDeliveries.accountId, account.id),
        eq(whatsappDeliveries.workspaceId, account.workspaceId),
        eq(whatsappDeliveries.recipientId, recipient.id),
        eq(whatsappDeliveries.providerMessageId, context),
        eq(whatsappDeliveries.kind, "reminder"),
        isNotNull(whatsappDeliveries.acceptedAt),
        inArray(whatsappDeliveries.state, ["accepted", "delivered", "read"]),
        isNull(invoices.deletedAt),
        isNotNull(invoices.issuedAt),
        eq(invoices.customerId, recipient.customerId),
      ),
    )
    .for("share");
  return matched &&
    hostedFrameDigest(matched.job.frame) === matched.job.frameDigest
    ? report
    : null;
}
