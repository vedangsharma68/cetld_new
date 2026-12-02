import "server-only";
import { sql } from "drizzle-orm";
import {
  bigint,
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

export const workerFixtureSchema = pgSchema("worker_fixture");
const time = (name: string) => timestamp(name, { withTimezone: true });
export const consentCategories = [
  "invoice_updates",
  "customer_service",
] as const;
export type ConsentCategory = (typeof consentCategories)[number];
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

export const suppressions = workerFixtureSchema
  .table("phone_suppressions", {
    phone: text().primaryKey(),
    sourceMessageId: text("source_message_id"),
    suppressedAt: time("suppressed_at").notNull(),
  })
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
      state: text({
        enum: ["pending", "queued", "sent", "blocked", "failed", "cancelled"],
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
        sql`${t.state} in ('pending','queued','sent','blocked','failed','cancelled')`,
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
      state: text({ enum: ["queued", "sent", "blocked", "failed"] })
        .notNull()
        .default("queued"),
      attempts: integer().notNull().default(0),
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
      check(
        "outbox_kind",
        sql`(${t.kind} = 'reply' and ${t.reminderId} is null) or (${t.kind} = 'reminder' and ${t.reminderId} = ${t.key} and ${t.reminderId} is not null)`,
      ),
      check(
        "outbox_state",
        sql`${t.state} in ('queued','sent','blocked','failed')`,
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
      mediaId: text("media_id"),
      mediaType: text("media_type"),
      invoiceReview: jsonb("invoice_review").$type<OfflineInvoiceReview>(),
      replyText: text("reply_text"),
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
        .where(sql`${t.kind} in ('invoice_review','review_choice')`),
      index()
        .on(t.finishedAt, t.id)
        .where(
          sql`${t.kind} = 'ping' and ${t.state} = 'done' and ${t.archivedAt} is null`,
        ),
      check(
        "inbox_kind",
        sql`(${t.kind} = 'delivery_observed' and ${t.outboxId} is not null) or (${t.kind} in ('opt_out','ping','unsupported','invoice_review','review_choice') and ${t.outboxId} is null)`,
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
