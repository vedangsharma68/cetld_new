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
      state: text({ enum: ["pending", "held", "applied"] }).notNull(),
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
        sql`${t.state} in ('pending','held','applied')`,
      ),
      check(
        "hosted_whatsapp_event_digest",
        sql`${t.digest} ~ '^[a-f0-9]{64}$'`,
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
      kind: text({ enum: ["reply", "reminder"] }).notNull(),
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
      availableAt: time("available_at")
        .notNull()
        .default(sql`clock_timestamp()`),
      attempts: integer().notNull().default(0),
      attemptToken: uuid("attempt_token"),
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
