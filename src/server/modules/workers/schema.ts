import "server-only";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { customers } from "@/server/db/schema/customers";
import { invoices } from "@/server/db/schema/invoices";
import { workspaces } from "@/server/db/schema/workspaces";
import type { OfflineInvoiceReview } from "../../../../ai/offline-invoice-review.mjs";
import type { OwnerReviewButton } from "../../../../automation/whatsapp/owner-action-buttons.mjs";
import type { InvoiceCommand, InvoiceRequest } from "./invoice-command";
import type { AccountingBinding } from "./config";

export const workerFixtureSchema = pgSchema("worker_fixture");
const time = (name: string) => timestamp(name, { withTimezone: true });
export const deliveryStatuses = [
  "sent",
  "delivered",
  "read",
  "failed",
] as const;
export type DeliveryStatus = (typeof deliveryStatuses)[number];
type PrivacyFixture = {
  terms: string[];
  localTerms: string[];
  values: string[];
  identifiers: string[];
};
export type ReminderApproval = {
  revision: string;
  phone: string;
  catalog: {
    found: true;
    name: string;
    language: string;
    status: "APPROVED";
    category: "UTILITY";
    components: { type: "BODY"; text: string }[];
  };
  parameters: string[];
  body: string;
};
export const deliveryControl = workerFixtureSchema
  .table(
    "delivery_control",
    {
      id: integer().primaryKey(),
      admissionRevision: text("admission_revision").notNull(),
      paused: boolean().notNull().default(false),
    },
    (t) => [
      check("single_delivery_control", sql`${t.id} = 1`),
      check(
        "fixture_admission_hash",
        sql`${t.admissionRevision} ~ '^[a-f0-9]{64}$'`,
      ),
    ],
  )
  .enableRLS();
export const consentCategories = [
  "invoice_updates",
  "customer_service",
] as const;
export type ConsentCategory = (typeof consentCategories)[number];
export type FixtureAction =
  | { kind: "button"; id: string; contextId?: string }
  | { kind: "confirm"; contextId?: string }
  | { kind: "correction"; text: string; contextId?: string }
  | { kind: "customer_status"; invoiceNumber: string }
  | InvoiceCommand;
export const recipients = workerFixtureSchema
  .table(
    "recipients",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      customerId: uuid("customer_id"),
      fixturePhone: text("fixture_phone"),
      ownerId: uuid("owner_id"),
      verificationId: uuid("verification_id").unique(),
      verifiedAt: time("verified_at"),
      categories: text({ enum: consentCategories })
        .array()
        .notNull()
        .default(sql`array['invoice_updates','customer_service']::text[]`),
      consentedAt: time("consented_at"),
      revokedAt: time("revoked_at"),
    },
    (t) => [
      unique().on(t.workspaceId, t.id),
      unique().on(t.workspaceId, t.fixturePhone),
      unique().on(t.workspaceId, t.ownerId),
      check(
        "fixture_phone_e164",
        sql`${t.fixturePhone} ~ '^\\+[1-9][0-9]{6,14}$'`,
      ),
      foreignKey({
        columns: [t.workspaceId, t.customerId],
        foreignColumns: [customers.workspaceId, customers.id],
      }),
      foreignKey({
        columns: [t.workspaceId, t.ownerId],
        foreignColumns: [workspaces.id, workspaces.ownerId],
      }),
      check(
        "fixture_recipient_subject",
        sql`(${t.customerId} is not null and ${t.ownerId} is null and ${t.verificationId} is null and ${t.verifiedAt} is null)
          or (${t.customerId} is null and ${t.ownerId} is not null and ${t.fixturePhone} is not null and ${t.verificationId} is not null and ${t.verifiedAt} is not null)`,
      ),
      check(
        "fixture_consent_categories",
        sql`${t.categories} <@ array['invoice_updates','customer_service']::text[] and array_position(${t.categories}, null) is null`,
      ),
    ],
  )
  .enableRLS();

export const consentEvidence = workerFixtureSchema
  .table(
    "consent_evidence",
    {
      id: uuid().primaryKey(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      source: text().notNull(),
      textVersion: text("text_version").notNull(),
      categories: text({ enum: consentCategories }).array().notNull(),
      consentedAt: time("consented_at").notNull(),
      revokedAt: time("revoked_at"),
      revokedVia: text("revoked_via"),
    },
    (t) => [
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
    ],
  )
  .enableRLS();

export const privacyFixtures = workerFixtureSchema
  .table(
    "privacy_snapshots",
    {
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").primaryKey(),
      snapshot: jsonb().$type<PrivacyFixture>().notNull(),
    },
    (t) => [
      foreignKey({
        name: "fixture_privacy_recipient_fk",
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
    ],
  )
  .enableRLS();

export const suppressions = workerFixtureSchema
  .table("phone_suppressions", {
    phone: text().primaryKey(),
    sourceMessageId: text("source_message_id"),
    suppressedAt: time("suppressed_at").notNull(),
  })
  .enableRLS();

export const workspaceSuppressions = workerFixtureSchema
  .table(
    "workspace_suppressions",
    {
      workspaceId: uuid("workspace_id")
        .notNull()
        .references(() => workspaces.id),
      phone: text().notNull(),
      sourceMessageId: text("source_message_id"),
      suppressedAt: time("suppressed_at").notNull(),
      reason: text({ enum: ["stop", "refusal", "manual"] }).notNull(),
    },
    (t) => [unique().on(t.workspaceId, t.phone)],
  )
  .enableRLS();

// Retained queue evidence is outside both runnable queues. In-flight and
// ambiguous work must be reconciled before any future replay.
export const retainedQueue = workerFixtureSchema
  .table(
    "retained_queue",
    {
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      direction: text({ enum: ["inbound", "outbound"] }).notNull(),
      sourceId: text("source_id").notNull(),
      sourceKey: text("source_key").notNull(),
      providerMessageId: text("provider_message_id"),
      sourceState: text("source_state").notNull(),
      attempts: integer().notNull(),
      createdAt: time("created_at").notNull(),
      nextAttemptAt: time("next_attempt_at"),
      disposition: text({ enum: ["held", "terminal"] }).notNull(),
    },
    (t) => [
      unique().on(t.workspaceId, t.direction, t.sourceId),
      unique().on(t.workspaceId, t.direction, t.sourceKey),
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
    ],
  )
  .enableRLS();

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
export const mediaFixtures = workerFixtureSchema
  .table(
    "media",
    {
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      mediaId: text("media_id").notNull(),
      mimeType: text("mime_type").notNull(),
      bytes: bytea().notNull(),
      originalFileName: text("original_file_name"),
    },
    (t) => [
      unique().on(t.workspaceId, t.recipientId, t.mediaId),
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
      check("media_size", sql`octet_length(${t.bytes}) between 1 and 10485760`),
      check(
        "media_mime",
        sql`${t.mimeType} in ('image/jpeg','image/png','image/webp','application/pdf')`,
      ),
    ],
  )
  .enableRLS();

// Private, transactional file storage for the isolated worker database.
// The candidate invoice row retains the production owner/invoice path.
export const fixtureInvoiceFiles = workerFixtureSchema
  .table(
    "invoice_files",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      invoiceId: uuid("invoice_id").notNull().unique(),
      ownerId: uuid("owner_id").notNull(),
      path: text().notNull().unique(),
      originalFileName: text("original_file_name").notNull(),
      mimeType: text("mime_type").notNull(),
      size: integer().notNull(),
      sha256: text().notNull(),
      bytes: bytea().notNull(),
    },
    (t) => [
      foreignKey({
        name: "fixture_file_invoice_scope_fk",
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "fixture_file_owner_scope_fk",
        columns: [t.workspaceId, t.ownerId],
        foreignColumns: [workspaces.id, workspaces.ownerId],
      }),
      check(
        "fixture_invoice_file_bytes",
        sql`${t.size} = octet_length(${t.bytes})
      and ${t.size} between 1 and 10485760 and ${t.sha256} = encode(sha256(${t.bytes}), 'hex')`,
      ),
      check(
        "fixture_invoice_file_path",
        sql`${t.mimeType} in ('application/pdf','image/jpeg','image/png')
      and ${t.path} = ${t.ownerId}::text || '/' || ${t.invoiceId}::text ||
        case ${t.mimeType} when 'image/jpeg' then '.jpg' when 'image/png' then '.png' else '.pdf' end`,
      ),
    ],
  )
  .enableRLS();

export const reminders = workerFixtureSchema
  .table(
    "reminders",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      invoiceId: uuid("invoice_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      scheduledFor: time("scheduled_for").notNull(),
      revision: integer().notNull(),
      epoch: bigint({ mode: "bigint" }).notNull(),
      approval: jsonb().$type<ReminderApproval>(),
      state: text({
        enum: [
          "pending",
          "queued",
          "sent",
          "blocked",
          "failed",
          "cancelled",
          "quarantined",
        ],
      })
        .notNull()
        .default("pending"),
      errorCode: text("error_code"),
    },
    (t) => [
      unique().on(t.workspaceId, t.id),
      unique().on(t.workspaceId, t.invoiceId, t.scheduledFor),
      foreignKey({
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
      index()
        .on(t.scheduledFor, t.id)
        .where(sql`${t.state} = 'pending'`),
      check(
        "reminder_state",
        sql`${t.state} in ('pending','queued','sent','blocked','failed','cancelled','quarantined')`,
      ),
    ],
  )
  .enableRLS();

export const outbox = workerFixtureSchema
  .table(
    "outbox",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      reminderId: uuid("reminder_id"),
      kind: text({ enum: ["reply", "reminder"] }).notNull(),
      key: uuid("idempotency_key").notNull(),
      state: text({
        enum: ["queued", "handoff", "sent", "blocked", "failed", "quarantined"],
      })
        .notNull()
        .default("queued"),
      attempts: integer().notNull().default(0),
      frame: text(),
      leaseToken: uuid("lease_token"),
      leaseUntil: time("lease_until"),
      availableAt: time("available_at").notNull().defaultNow(),
      finishedAt: time("finished_at"),
      errorCode: text("error_code"),
    },
    (t) => [
      unique().on(t.workspaceId, t.id),
      unique().on(t.workspaceId, t.kind, t.key),
      unique().on(t.reminderId),
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
      foreignKey({
        columns: [t.workspaceId, t.reminderId],
        foreignColumns: [reminders.workspaceId, reminders.id],
      }),
      index()
        .on(t.availableAt, t.id)
        .where(sql`${t.state} = 'queued'`),
      index()
        .on(t.leaseUntil, t.id)
        .where(sql`${t.state} = 'handoff'`),
      check(
        "outbox_kind",
        sql`(${t.kind} = 'reply' and ${t.reminderId} is null) or (${t.kind} = 'reminder' and ${t.reminderId} = ${t.key} and ${t.reminderId} is not null)`,
      ),
      check(
        "outbox_state",
        sql`${t.state} in ('queued','handoff','sent','blocked','failed','quarantined')`,
      ),
      check(
        "outbox_handoff_lease",
        sql`(${t.state} = 'handoff' and ${t.leaseToken} is not null and ${t.leaseUntil} is not null)
         or (${t.state} <> 'handoff' and ${t.leaseToken} is null and ${t.leaseUntil} is null)`,
      ),
    ],
  )
  .enableRLS();

export const receipts = workerFixtureSchema
  .table("receipts", {
    outboxId: uuid("outbox_id")
      .primaryKey()
      .references(() => outbox.id),
    acceptedAt: time("accepted_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    observedAt: time("observed_at"),
    deliveryStatus: text("delivery_status", { enum: deliveryStatuses }),
    frameDigest: text("frame_digest"),
  })
  .enableRLS();

export const inbox = workerFixtureSchema
  .table(
    "inbox",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      outboxId: uuid("outbox_id"),
      key: uuid("event_key").notNull(),
      callbackDigest: text("callback_digest"),
      providerTimestamp: time("provider_timestamp"),
      deliveryStatus: text("delivery_status", { enum: deliveryStatuses }),
      mediaId: text("media_id"),
      mediaType: text("media_type"),
      invoiceReview: jsonb("invoice_review").$type<OfflineInvoiceReview>(),
      replyText: text("reply_text"),
      replyButtons: jsonb("reply_buttons").$type<OwnerReviewButton[]>(),
      reviewExpiresAt: time("review_expires_at"),
      promptForReviewId: uuid("prompt_for_review_id"),
      actionInput: jsonb("action_input").$type<FixtureAction>(),
      reviewChoice: text("review_choice", {
        enum: ["issued", "supplier", "cancel"],
      }),
      kind: text({
        enum: [
          "opt_out",
          "delivery_observed",
          "ping",
          "unsupported",
          "invoice_review",
          "review_choice",
          "review_action",
          "customer_status",
          "invoice_command",
        ],
      }).notNull(),
      state: text({ enum: ["queued", "done", "review"] })
        .notNull()
        .default("queued"),
      createdAt: time("created_at").notNull().defaultNow(),
      finishedAt: time("finished_at"),
      archivedAt: time("archived_at"),
      errorCode: text("error_code"),
    },
    (t) => [
      unique().on(t.workspaceId, t.key),
      unique().on(t.workspaceId, t.recipientId, t.id),
      foreignKey({
        name: "inbox_review_prompt_scope_fk",
        columns: [t.workspaceId, t.recipientId, t.promptForReviewId],
        foreignColumns: [t.workspaceId, t.recipientId, t.id],
      }),
      foreignKey({
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
      foreignKey({
        columns: [t.workspaceId, t.outboxId],
        foreignColumns: [outbox.workspaceId, outbox.id],
      }),
      index()
        .on(t.createdAt, t.id)
        .where(sql`${t.state} = 'queued'`),
      index()
        .on(t.workspaceId, t.recipientId, t.createdAt, t.id)
        .where(
          sql`${t.kind} in ('invoice_review','review_choice','review_action','invoice_command','customer_status')`,
        ),
      index()
        .on(t.finishedAt, t.id)
        .where(
          sql`${t.kind} = 'ping' and ${t.state} = 'done' and ${t.archivedAt} is null`,
        ),
      check(
        "inbox_kind",
        sql`(${t.kind} = 'delivery_observed' and ${t.outboxId} is not null) or (${t.kind} in ('opt_out','ping','unsupported','invoice_review','review_choice','review_action','customer_status','invoice_command') and ${t.outboxId} is null)`,
      ),
      check(
        "inbox_action_input",
        sql`(${t.kind} in ('review_action','customer_status','invoice_command') and ${t.actionInput} is not null and jsonb_typeof(${t.actionInput}) = 'object'
            and coalesce((${t.kind} = 'customer_status' and ${t.actionInput}->>'kind' = 'customer_status')
              or (${t.kind} = 'invoice_command' and ${t.actionInput}->>'kind' in ('invoice_command','invoice_decision','reminder_reply'))
              or (${t.kind} = 'review_action' and ${t.actionInput}->>'kind' in ('button','confirm','correction')), false))
          or (${t.kind} not in ('review_action','customer_status','invoice_command') and ${t.actionInput} is null)`,
      ),
      check(
        "inbox_delivery_status",
        sql`${t.deliveryStatus} is null or
        (${t.kind} = 'delivery_observed' and ${t.deliveryStatus} in ('sent','delivered','read','failed'))`,
      ),
      check(
        "inbox_review_choice",
        sql`(${t.kind} = 'review_choice' and ${t.reviewChoice} is not null and ${t.reviewChoice} in ('issued','supplier','cancel')) or (${t.kind} <> 'review_choice' and ${t.reviewChoice} is null)`,
      ),
      check(
        "inbox_media",
        sql`(${t.kind} = 'invoice_review' and ${t.mediaId} is not null and ${t.mediaType} is not null) or (${t.kind} <> 'invoice_review' and ${t.mediaId} is null and ${t.mediaType} is null)`,
      ),
      check("inbox_state", sql`${t.state} in ('queued','done','review')`),
    ],
  )
  .enableRLS();

export const reviewConfirmations = workerFixtureSchema
  .table(
    "review_confirmations",
    {
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      sourceId: uuid("source_id").primaryKey(),
      approvedReviewId: uuid("approved_review_id").notNull(),
      confirmationEventId: uuid("confirmation_event_id").notNull().unique(),
      confirmedAt: time("confirmed_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      invoice: jsonb().$type<OfflineInvoiceReview["invoice"]>().notNull(),
      savedInvoiceId: uuid("saved_invoice_id").unique(),
      evidence:
        jsonb().$type<
          Pick<
            OfflineInvoiceReview,
            "printedEvidence" | "ownerProvidedFacts" | "fixtureDocument"
          >
        >(),
    },
    (t) => [
      foreignKey({
        name: "review_confirmation_saved_invoice_scope_fk",
        columns: [t.workspaceId, t.savedInvoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "review_confirmation_source_scope_fk",
        columns: [t.workspaceId, t.recipientId, t.sourceId],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
      foreignKey({
        name: "review_confirmation_approved_scope_fk",
        columns: [t.workspaceId, t.recipientId, t.approvedReviewId],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
      foreignKey({
        name: "review_confirmation_event_scope_fk",
        columns: [t.workspaceId, t.recipientId, t.confirmationEventId],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
    ],
  )
  .enableRLS();

export const invoiceEffects = workerFixtureSchema
  .table(
    "invoice_effects",
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      invoiceId: uuid("invoice_id").notNull(),
      kind: text({ enum: ["private_bucket", "accounting"] }).notNull(),
      state: text({
        enum: ["awaiting_approval", "pending", "dispatching", "done", "review"],
      }).notNull(),
      expectedFacts: text("expected_facts").notNull(),
      accountingBinding: jsonb("accounting_binding").$type<AccountingBinding>(),
      approvedEventId: uuid("approved_event_id"),
      attempts: integer().notNull().default(0),
      availableAt: time("available_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      errorCode: text("error_code"),
    },
    (t) => [
      unique().on(t.invoiceId, t.kind),
      foreignKey({
        name: "fixture_effect_invoice_fk",
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "fixture_effect_recipient_fk",
        columns: [t.workspaceId, t.recipientId],
        foreignColumns: [recipients.workspaceId, recipients.id],
      }),
      foreignKey({
        name: "fixture_effect_approval_fk",
        columns: [t.workspaceId, t.recipientId, t.approvedEventId],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
      check(
        "fixture_invoice_effect_facts",
        sql`${t.expectedFacts} ~ '^[a-f0-9]{64}$' and ${t.attempts} between 0 and 5`,
      ),
      check(
        "fixture_invoice_effect_state",
        sql`
    (${t.kind} = 'private_bucket' and ${t.state} in ('pending','done','review') and ${t.approvedEventId} is null and ${t.accountingBinding} is null)
    or (${t.kind} = 'accounting' and (
      (${t.state} = 'awaiting_approval' and ${t.approvedEventId} is null)
      or (${t.state} in ('pending','dispatching','done','review') and ${t.approvedEventId} is not null and ${t.accountingBinding} is not null)
    ))`,
      ),
    ],
  )
  .enableRLS();

export const invoiceTurns = workerFixtureSchema
  .table(
    "invoice_turns",
    {
      eventId: uuid("event_id").primaryKey(),
      workspaceId: uuid("workspace_id").notNull(),
      recipientId: uuid("recipient_id").notNull(),
      invoiceId: uuid("invoice_id").notNull(),
      revision: integer().notNull(),
      subject: text({
        enum: ["reference", "proposal", "reminder_reply"],
      }).notNull(),
      contentDigest: text("content_digest").notNull(),
      request: jsonb().$type<InvoiceRequest>(),
      reminderId: uuid("reminder_id"),
      report: text({ enum: ["reported_paid", "need_more_time"] }),
      decidedBy: uuid("decided_by").unique(),
      expiresAt: time("expires_at").notNull(),
    },
    (t) => [
      foreignKey({
        name: "fixture_turn_event_fk",
        columns: [t.workspaceId, t.recipientId, t.eventId],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
      foreignKey({
        name: "fixture_turn_decision_fk",
        columns: [t.workspaceId, t.recipientId, t.decidedBy],
        foreignColumns: [inbox.workspaceId, inbox.recipientId, inbox.id],
      }),
      foreignKey({
        name: "fixture_turn_invoice_fk",
        columns: [t.workspaceId, t.invoiceId],
        foreignColumns: [invoices.workspaceId, invoices.id],
      }),
      foreignKey({
        name: "fixture_turn_reminder_fk",
        columns: [t.workspaceId, t.reminderId],
        foreignColumns: [reminders.workspaceId, reminders.id],
      }),
      unique().on(t.reminderId, t.report),
      check(
        "fixture_turn_content_digest",
        sql`${t.contentDigest} ~ '^[a-f0-9]{64}$'`,
      ),
      check(
        "fixture_turn_shape",
        sql`
    (${t.subject} = 'reference' and ${t.request} is null and ${t.report} is null and ${t.reminderId} is null and ${t.decidedBy} is null)
    or (${t.subject} = 'proposal' and ${t.request} is not null and ${t.report} is null and ${t.reminderId} is null)
    or (${t.subject} = 'reminder_reply' and ${t.request} is null and ${t.report} is not null and ${t.report} in ('reported_paid','need_more_time') and ${t.reminderId} is not null and ${t.decidedBy} is null)
  `,
      ),
    ],
  )
  .enableRLS();
