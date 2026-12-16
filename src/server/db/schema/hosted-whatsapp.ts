import "server-only";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type { OfflineInvoiceReview } from "../../../../ai/offline-invoice-review.mjs";
import { customers } from "./customers";
import { invoices } from "./invoices";
import { workspaces } from "./workspaces";

export const hostedWhatsAppSchema = pgSchema("hosted_whatsapp");
const time = (name: string) => timestamp(name, { withTimezone: true });

export const whatsappAccounts = hostedWhatsAppSchema
  .table(
    "accounts",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id")
        .notNull()
        .references(() => workspaces.id),
      wabaId: text("waba_id").notNull(),
      phoneNumberId: text("phone_number_id").notNull(),
      intakeSince: time("intake_since").notNull(),
      intakeEnabled: boolean("intake_enabled").notNull().default(false),
    },
    (t) => [
      unique().on(t.id, t.workspaceId),
      unique().on(t.wabaId, t.phoneNumberId),
      check(
        "hosted_whatsapp_account_ids",
        sql`${t.wabaId} ~ '^[0-9]{1,32}$' and ${t.phoneNumberId} ~ '^[0-9]{1,32}$'`,
      ),
    ],
  )
  .enableRLS();

export const whatsappRecipients = hostedWhatsAppSchema
  .table(
    "recipients",
    {
      id: uuid().primaryKey().defaultRandom(),
      accountId: uuid("account_id").notNull(),
      workspaceId: uuid("workspace_id").notNull(),
      phone: text().notNull(),
      ownerId: uuid("owner_id"),
      customerId: uuid("customer_id"),
      verifiedAt: time("verified_at").notNull(),
      verificationReference: text("verification_reference").notNull(),
      serviceConsentedAt: time("service_consented_at"),
      reminderConsentedAt: time("reminder_consented_at"),
      revokedAt: time("revoked_at"),
    },
    (t) => [
      unique().on(t.accountId, t.phone),
      unique().on(t.accountId, t.workspaceId, t.id),
      foreignKey({
        columns: [t.accountId, t.workspaceId],
        foreignColumns: [whatsappAccounts.id, whatsappAccounts.workspaceId],
      }),
      foreignKey({
        columns: [t.workspaceId, t.ownerId],
        foreignColumns: [workspaces.id, workspaces.ownerId],
      }),
      foreignKey({
        columns: [t.workspaceId, t.customerId],
        foreignColumns: [customers.workspaceId, customers.id],
      }),
      check(
        "hosted_whatsapp_recipient_subject",
        sql`num_nonnulls(${t.ownerId}, ${t.customerId}) = 1`,
      ),
      check(
        "hosted_whatsapp_recipient_phone",
        sql`${t.phone} ~ '^[+][1-9][0-9]{6,14}$'`,
      ),
      check(
        "hosted_whatsapp_verification_reference",
        sql`length(btrim(${t.verificationReference})) between 1 and 256`,
      ),
    ],
  )
  .enableRLS();

export type HostedOwnerReview = {
  draft: OfflineInvoiceReview;
  media: { id: string; mimeType: string; size: number; sha256: string };
  replyBody: string;
  buttonIds: string[];
  confirmed: boolean;
};

export const whatsappWorkerControl = hostedWhatsAppSchema
  .table(
    "worker_control",
    {
      id: integer().primaryKey(),
      admissionRevision: text("admission_revision").notNull(),
      workerPaused: boolean("worker_paused").notNull().default(false),
      servicePaused: boolean("service_paused").notNull().default(false),
      ownerPaused: boolean("owner_paused").notNull().default(false),
      mediaPaused: boolean("media_paused").notNull().default(false),
      remindersPaused: boolean("reminders_paused").notNull().default(false),
    },
    (t) => [
      check(
        "hosted_whatsapp_control_singleton",
        sql`${t.id} = 1 and ${t.admissionRevision} ~ '^[a-f0-9]{64}$'`,
      ),
    ],
  )
  .enableRLS();

export const whatsappEvents = hostedWhatsAppSchema
  .table(
    "events",
    {
      id: uuid().primaryKey().defaultRandom(),
      accountId: uuid("account_id").notNull(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id"),
      providerId: text("provider_id").notNull(),
      kind: text({ enum: ["message", "status"] }).notNull(),
      status: text().notNull().default(""),
      phone: text().notNull(),
      providerTimestamp: time("provider_timestamp"),
      receivedAt: time("received_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      digest: text().notNull(),
      payload: jsonb().$type<Record<string, unknown>>().notNull(),
      state: text({
        enum: ["pending", "processing", "held", "applied"],
      }).notNull(),
      attempts: integer().notNull().default(0),
      availableAt: time("available_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      leaseToken: uuid("lease_token"),
      leaseUntil: time("lease_until"),
      ownerReview: jsonb("owner_review").$type<HostedOwnerReview>(),
      reviewExpiresAt: time("review_expires_at"),
      resultCode: text("result_code"),
    },
    (t) => [
      unique().on(t.accountId, t.kind, t.providerId, t.status),
      unique().on(t.id, t.accountId, t.workspaceId, t.recipientId),
      foreignKey({
        columns: [t.accountId, t.workspaceId],
        foreignColumns: [whatsappAccounts.id, whatsappAccounts.workspaceId],
      }),
      foreignKey({
        columns: [t.accountId, t.workspaceId, t.recipientId],
        foreignColumns: [
          whatsappRecipients.accountId,
          whatsappRecipients.workspaceId,
          whatsappRecipients.id,
        ],
      }),
      index("hosted_whatsapp_pending_events")
        .on(t.receivedAt)
        .where(sql`${t.state} = 'pending'`),
      check(
        "hosted_whatsapp_event_kind",
        sql`(${t.kind} = 'message' and ${t.status} = '') or (${t.kind} = 'status' and ${t.status} in ('sent','delivered','read','failed'))`,
      ),
      check(
        "hosted_whatsapp_event_state",
        sql`${t.state} in ('pending','processing','held','applied')`,
      ),
      check(
        "hosted_whatsapp_event_lease",
        sql`${t.attempts} between 0 and 4 and
        (${t.state} = 'processing' and ${t.leaseToken} is not null and ${t.leaseUntil} is not null
          or ${t.state} <> 'processing' and ${t.leaseToken} is null and ${t.leaseUntil} is null)`,
      ),
      check(
        "hosted_whatsapp_review_pair",
        sql`(${t.ownerReview} is null) = (${t.reviewExpiresAt} is null)`,
      ),
      index("hosted_whatsapp_event_recovery")
        .on(t.leaseUntil)
        .where(sql`${t.state} = 'processing'`),
      index("hosted_whatsapp_event_recipient_order").on(
        t.accountId,
        t.recipientId,
        t.receivedAt,
        t.id,
      ),
      check(
        "hosted_whatsapp_event_digest",
        sql`${t.digest} ~ '^[a-f0-9]{64}$'`,
      ),
    ],
  )
  .enableRLS();

export const whatsappConsentGrants = hostedWhatsAppSchema
  .table(
    "consent_grants",
    {
      eventId: uuid("event_id").primaryKey(),
      accountId: uuid("account_id").notNull(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      category: text({ enum: ["service", "reminder"] }).notNull(),
    },
    (t) => [
      unique("hosted_consent_grant_category_unique").on(
        t.eventId,
        t.accountId,
        t.workspaceId,
        t.recipientId,
        t.category,
      ),
      foreignKey({
        name: "hosted_consent_event_fk",
        columns: [t.eventId, t.accountId, t.workspaceId, t.recipientId],
        foreignColumns: [
          whatsappEvents.id,
          whatsappEvents.accountId,
          whatsappEvents.workspaceId,
          whatsappEvents.recipientId,
        ],
      }),
      index("hosted_consent_recipient_category").on(
        t.accountId,
        t.recipientId,
        t.category,
      ),
      check(
        "hosted_consent_category",
        sql`${t.category} in ('service', 'reminder')`,
      ),
    ],
  )
  .enableRLS();

export const whatsappSuppressions = hostedWhatsAppSchema
  .table(
    "suppressions",
    {
      accountId: uuid("account_id")
        .notNull()
        .references(() => whatsappAccounts.id),
      phone: text().notNull(),
      eventId: uuid("event_id")
        .notNull()
        .references(() => whatsappEvents.id),
      suppressedAt: time("suppressed_at")
        .notNull()
        .default(sql`clock_timestamp()`),
    },
    (t) => [primaryKey({ columns: [t.accountId, t.phone] })],
  )
  .enableRLS();

export const whatsappReminderApprovals = hostedWhatsAppSchema
  .table(
    "reminder_approvals",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      accountId: uuid("account_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      invoiceId: uuid("invoice_id").notNull(),
      ownerId: uuid("owner_id").notNull(),
      scheduledFor: time("scheduled_for").notNull(),
      approvedAt: time("approved_at").notNull(),
      approvalReference: text("approval_reference").notNull(),
      phone: text().notNull(),
      invoiceRevision: integer("invoice_revision").notNull(),
      automationVersion: text("automation_version").notNull(),
      catalogRevision: text("catalog_revision").notNull(),
      body: text().notNull(),
      parameters: jsonb().$type<string[]>().notNull(),
      state: text({ enum: ["approved", "queued", "blocked"] })
        .notNull()
        .default("approved"),
    },
    (t) => [
      unique().on(t.id, t.accountId, t.workspaceId, t.invoiceId, t.recipientId),
      unique().on(t.accountId, t.invoiceId, t.scheduledFor),
      foreignKey({
        name: "hosted_reminder_recipient_fk",
        columns: [t.accountId, t.workspaceId, t.recipientId],
        foreignColumns: [
          whatsappRecipients.accountId,
          whatsappRecipients.workspaceId,
          whatsappRecipients.id,
        ],
      }),
      foreignKey({
        name: "hosted_reminder_invoice_fk",
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "hosted_reminder_owner_fk",
        columns: [t.workspaceId, t.ownerId],
        foreignColumns: [workspaces.id, workspaces.ownerId],
      }),
      index("hosted_reminder_due")
        .on(t.scheduledFor)
        .where(sql`${t.state} = 'approved'`),
      check(
        "hosted_reminder_approval_state",
        sql`${t.state} in ('approved','queued','blocked')`,
      ),
      check(
        "hosted_reminder_approval_ref",
        sql`length(btrim(${t.approvalReference})) between 1 and 256 and ${t.approvedAt} <= ${t.scheduledFor}`,
      ),
    ],
  )
  .enableRLS();

export const whatsappDeliveries = hostedWhatsAppSchema
  .table(
    "deliveries",
    {
      id: uuid().primaryKey().defaultRandom(),
      accountId: uuid("account_id").notNull(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      invoiceId: uuid("invoice_id"),
      sourceEventId: uuid("source_event_id"),
      consentEventId: uuid("consent_event_id"),
      reminderApprovalId: uuid("reminder_approval_id"),
      kind: text({ enum: ["reply", "reminder"] }).notNull(),
      consentCategory: text("consent_category", {
        enum: ["service", "reminder"],
      })
        .notNull()
        .generatedAlwaysAs(
          sql`case when "kind" = 'reminder' then 'reminder' else 'service' end`,
        ),
      state: text({
        enum: [
          "queued",
          "blocked",
          "handoff",
          "accepted",
          "ambiguous",
          "failed",
          "delivered",
          "read",
        ],
      })
        .notNull()
        .default("queued"),
      frame: text().notNull(),
      frameDigest: text("frame_digest").notNull(),
      admissionRevision: text("admission_revision").notNull(),
      resultCode: text("result_code"),
      availableAt: time("available_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      attempts: integer().notNull().default(0),
      attemptToken: uuid("attempt_token"),
      leaseUntil: time("lease_until"),
      providerMessageId: text("provider_message_id"),
      acceptedAt: time("accepted_at"),
    },
    (t) => [
      unique().on(t.accountId, t.providerMessageId),
      unique().on(t.accountId, t.sourceEventId),
      foreignKey({
        columns: [t.accountId, t.workspaceId, t.recipientId],
        foreignColumns: [
          whatsappRecipients.accountId,
          whatsappRecipients.workspaceId,
          whatsappRecipients.id,
        ],
      }),
      foreignKey({
        columns: [t.sourceEventId, t.accountId, t.workspaceId, t.recipientId],
        foreignColumns: [
          whatsappEvents.id,
          whatsappEvents.accountId,
          whatsappEvents.workspaceId,
          whatsappEvents.recipientId,
        ],
      }),
      foreignKey({
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "hosted_delivery_consent_fk",
        columns: [
          t.consentEventId,
          t.accountId,
          t.workspaceId,
          t.recipientId,
          t.consentCategory,
        ],
        foreignColumns: [
          whatsappConsentGrants.eventId,
          whatsappConsentGrants.accountId,
          whatsappConsentGrants.workspaceId,
          whatsappConsentGrants.recipientId,
          whatsappConsentGrants.category,
        ],
      }),
      check(
        "hosted_delivery_requires_consent",
        sql`${t.state} not in ('queued','handoff') or ${t.consentEventId} is not null`,
      ),
      unique().on(t.reminderApprovalId),
      foreignKey({
        name: "hosted_delivery_reminder_fk",
        columns: [
          t.reminderApprovalId,
          t.accountId,
          t.workspaceId,
          t.invoiceId,
          t.recipientId,
        ],
        foreignColumns: [
          whatsappReminderApprovals.id,
          whatsappReminderApprovals.accountId,
          whatsappReminderApprovals.workspaceId,
          whatsappReminderApprovals.invoiceId,
          whatsappReminderApprovals.recipientId,
        ],
      }),
      index("hosted_whatsapp_invoice_delivery").on(t.workspaceId, t.invoiceId),
      check(
        "hosted_whatsapp_delivery_kind",
        sql`(${t.kind} = 'reply' and ${t.sourceEventId} is not null) or (${t.kind} = 'reminder' and ${t.invoiceId} is not null)`,
      ),
      check(
        "hosted_whatsapp_delivery_state",
        sql`${t.state} in ('queued','blocked','handoff','accepted','ambiguous','failed','delivered','read')`,
      ),
      check(
        "hosted_whatsapp_delivery_fingerprints",
        sql`${t.frameDigest} ~ '^[a-f0-9]{64}$' and ${t.admissionRevision} ~ '^[a-f0-9]{64}$'`,
      ),
      check(
        "hosted_whatsapp_delivery_attempt",
        sql`${t.attempts} >= 0 and (${t.state} not in ('handoff','ambiguous') or ${t.attemptToken} is not null)`,
      ),
      check(
        "hosted_whatsapp_delivery_acceptance",
        sql`(${t.providerMessageId} is null) = (${t.acceptedAt} is null) and (${t.state} not in ('accepted','delivered','read') or ${t.acceptedAt} is not null)`,
      ),
    ],
  )
  .enableRLS();
