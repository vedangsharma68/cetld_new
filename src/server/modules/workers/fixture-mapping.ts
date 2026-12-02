import "server-only";
import { z } from "zod";
import type { WorkerEnv } from "./config";
import { openWorkerDatabase } from "./db";
import {
  fixtureCustomerMatches,
  verifiedFixtureOwner,
} from "./recipient-scope";
import {
  consentCategories,
  consentEvidence,
  recipients,
  retainedQueue,
  suppressions,
  workspaceSuppressions,
} from "./schema";

const uuid = z.uuid();
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const key = z.string().min(1).max(256);
const reason = z.enum(["stop", "refusal", "manual"]);
const consent = z
  .strictObject({
    id: uuid,
    categories: z.array(z.enum(consentCategories)).min(1).max(2),
    source: z.enum([
      "owner_attestation",
      "invoice_line",
      "inbound_message",
      "verbal",
    ]),
    consent_text_version: z.string().trim().min(1).max(80),
    consented_at: instant,
    revoked_at: instant.nullable(),
    revoked_via: reason.nullable(),
  })
  .refine(
    (row) =>
      (row.revoked_at === null) === (row.revoked_via === null) &&
      (!row.revoked_at || row.revoked_at >= row.consented_at) &&
      new Set(row.categories).size === row.categories.length,
  );

const binding = z.discriminatedUnion("audience", [
  z.strictObject({
    audience: z.literal("owner"),
    id: uuid,
    phone,
    verification: z.strictObject({
      id: uuid,
      phone,
      requested_by: uuid,
      verified_at: instant,
      expires_at: instant,
    }),
  }),
  z.strictObject({
    audience: z.literal("customer"),
    id: uuid,
    phone,
    customer_id: uuid,
    consent: consent.nullable(),
  }),
]);

const queueFields = {
  source_id: key,
  recipient_id: uuid,
  phone,
  created_at: instant,
  attempts: z.number().int().min(0).max(10),
  next_attempt_at: instant.nullable(),
};
const queue = z.discriminatedUnion("direction", [
  z.strictObject({
    ...queueFields,
    direction: z.literal("inbound"),
    provider_message_id: key,
    status: z.enum(["pending", "processing", "done", "failed"]),
  }),
  z.strictObject({
    ...queueFields,
    direction: z.literal("outbound"),
    idempotency_key: key,
    provider_message_id: key.nullable(),
    status: z.enum([
      "pending",
      "accepted",
      "sent",
      "delivered",
      "read",
      "failed",
      "blocked",
      "unknown",
    ]),
  }),
]);

const snapshotSchema = z.strictObject({
  format: z.literal("synthetic-whatsapp-fixture/v1"),
  workspace_id: uuid,
  configured_owner_phone: phone.nullable(),
  bindings: z.array(binding).max(250),
  global_suppressions: z
    .array(
      z.strictObject({
        phone,
        suppressed_at: instant,
        source_message_id: key.nullable(),
      }),
    )
    .max(250),
  workspace_suppressions: z
    .array(
      z.strictObject({
        phone,
        suppressed_at: instant,
        source_message_id: key.nullable(),
        reason,
      }),
    )
    .max(250)
    .default([]),
  queue: z.array(queue).max(1000),
});

// Only the dedicated worker database can be opened here. The caller provides
// an explicit synthetic snapshot. There is no source database connection.
export async function mapSyntheticWhatsApp(env: WorkerEnv, input: unknown) {
  const snapshot = snapshotSchema.parse(input);
  const { db, close } = openWorkerDatabase(env);
  try {
    return await db.transaction(async (tx) => {
      const workspaceId = snapshot.workspace_id;
      const bindings = new Map(snapshot.bindings.map((row) => [row.id, row]));
      if (bindings.size !== snapshot.bindings.length)
        throw new Error("DUPLICATE_FIXTURE_BINDING");
      for (const row of snapshot.bindings) {
        const common = { id: row.id, workspaceId, fixturePhone: row.phone };
        if (row.audience === "owner") {
          const proof = row.verification;
          const owner = {
            workspaceId,
            ownerId: proof.requested_by,
            verifiedAt: proof.verified_at,
          };
          if (
            row.phone !== snapshot.configured_owner_phone ||
            row.phone !== proof.phone ||
            proof.verified_at > proof.expires_at ||
            !(await verifiedFixtureOwner(tx, owner))
          ) {
            throw new Error("FIXTURE_OWNER_UNVERIFIED");
          }
          await tx.insert(recipients).values({
            ...common,
            ...owner,
            verificationId: proof.id,
            categories: ["customer_service"],
            consentedAt: proof.verified_at,
          });
        } else {
          const customer = { ...common, customerId: row.customer_id };
          if (!(await fixtureCustomerMatches(tx, customer)))
            throw new Error("FIXTURE_CUSTOMER_MISMATCH");
          const consent = row.consent;
          await tx.insert(recipients).values({
            ...customer,
            categories: consent?.categories ?? [],
            consentedAt: consent?.consented_at,
            revokedAt: consent?.revoked_at,
          });
          if (consent)
            await tx.insert(consentEvidence).values({
              id: consent.id,
              workspaceId,
              recipientId: row.id,
              source: consent.source,
              categories: consent.categories,
              textVersion: consent.consent_text_version,
              consentedAt: consent.consented_at,
              revokedAt: consent.revoked_at,
              revokedVia: consent.revoked_via,
            });
        }
      }
      for (const row of snapshot.global_suppressions) {
        await tx.insert(suppressions).values({
          phone: row.phone,
          sourceMessageId: row.source_message_id,
          suppressedAt: row.suppressed_at,
        });
      }
      for (const row of snapshot.workspace_suppressions) {
        await tx.insert(workspaceSuppressions).values({
          workspaceId,
          phone: row.phone,
          sourceMessageId: row.source_message_id,
          suppressedAt: row.suppressed_at,
          reason: row.reason,
        });
      }
      let held = 0;
      for (const row of snapshot.queue) {
        if (bindings.get(row.recipient_id)?.phone !== row.phone)
          throw new Error("FIXTURE_QUEUE_SCOPE_MISMATCH");
        const inbound = row.direction === "inbound";
        const disposition = (
          inbound
            ? row.status === "pending" || row.status === "processing"
            : row.status === "pending" ||
              row.status === "accepted" ||
              row.status === "sent" ||
              row.status === "unknown"
        )
          ? "held"
          : "terminal";
        if (disposition === "held") held++;
        await tx.insert(retainedQueue).values({
          workspaceId,
          recipientId: row.recipient_id,
          direction: row.direction,
          sourceId: row.source_id,
          sourceState: row.status,
          providerMessageId: row.provider_message_id,
          sourceKey: inbound ? row.provider_message_id : row.idempotency_key,
          disposition,
          attempts: row.attempts,
          createdAt: row.created_at,
          nextAttemptAt: row.next_attempt_at,
        });
      }
      return {
        bindings: bindings.size,
        held,
        terminal: snapshot.queue.length - held,
      };
    });
  } finally {
    await close();
  }
}
