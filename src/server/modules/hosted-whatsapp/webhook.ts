import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  isOptOut,
  parseMetaMessages,
  parseMetaStatuses,
  verifyMetaSignature,
} from "../../../../automation/whatsapp/meta-callback.mjs";
import {
  whatsappAccounts,
  whatsappConsentGrants,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
  whatsappSuppressions,
} from "@/server/db/schema";
import { hostedConsentCommand } from "./consent";
import { BodyTooLarge, rawBody } from "../workers/whatsapp-webhook";
import {
  currentWhatsAppRecipient,
  lockWhatsAppPhone,
  type HostedTx,
} from "./scope";

const rawMessage = z
  .object({ timestamp: z.unknown().optional() })
  .passthrough();
const providerNumber = z.string().regex(/^\d{1,32}$/);
const envelope = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z
    .array(
      z.object({
        id: providerNumber,
        changes: z
          .array(
            z.object({
              field: z.string(),
              value: z
                .object({
                  metadata: z
                    .object({ phone_number_id: providerNumber })
                    .optional(),
                  messages: z.array(rawMessage).max(100).optional(),
                  statuses: z
                    .array(z.object({}).passthrough())
                    .max(100)
                    .optional(),
                })
                .passthrough(),
            }),
          )
          .max(100),
      }),
    )
    .max(100),
});
const headers = { "Cache-Control": "no-store" };
class CallbackConflict extends Error {}
class IntakeUnavailable extends Error {}
class InvalidCallback extends Error {}

type Account = typeof whatsappAccounts.$inferSelect;
type ProviderEvent = typeof whatsappEvents.$inferInsert;
type MetaMessage = ReturnType<typeof parseMetaMessages>[number] & {
  media_sha256?: string;
};
type MetaStatus = ReturnType<typeof parseMetaStatuses>[number];
type Transaction = <T>(run: (tx: HostedTx) => Promise<T>) => Promise<T>;

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function persistEvent(tx: HostedTx, event: ProviderEvent) {
  const [inserted] = await tx
    .insert(whatsappEvents)
    .values(event)
    .onConflictDoNothing({
      target: [
        whatsappEvents.accountId,
        whatsappEvents.kind,
        whatsappEvents.providerId,
        whatsappEvents.status,
      ],
    })
    .returning({ id: whatsappEvents.id });
  if (inserted) return inserted.id;
  const [existing] = await tx
    .select({
      digest: whatsappEvents.digest,
      workspaceId: whatsappEvents.workspaceId,
    })
    .from(whatsappEvents)
    .where(
      and(
        eq(whatsappEvents.accountId, event.accountId),
        eq(whatsappEvents.kind, event.kind),
        eq(whatsappEvents.providerId, event.providerId),
        eq(whatsappEvents.status, event.status ?? ""),
      ),
    );
  if (
    !existing ||
    existing.digest !== event.digest ||
    existing.workspaceId !== event.workspaceId
  )
    throw new CallbackConflict();
  return null;
}

const digest = (payload: Record<string, unknown>) =>
  createHash("sha256").update(JSON.stringify(payload)).digest("hex");

async function persistMessage(
  tx: HostedTx,
  account: Account,
  message: MetaMessage,
  now: Date,
) {
  const phone = message.sender_phone;
  await lockWhatsAppPhone(tx, account.id, phone);
  const recipient = await currentWhatsAppRecipient(
    tx,
    account.id,
    account.workspaceId,
    phone,
  );
  const timestamp = message.provider_timestamp
    ? new Date(message.provider_timestamp)
    : null;
  const fresh =
    timestamp &&
    timestamp <= now &&
    timestamp >= account.intakeSince &&
    timestamp.valueOf() > now.valueOf() - 86400000;
  const stop =
    (!timestamp || (timestamp >= account.intakeSince && timestamp <= now)) &&
    ["text", "button"].includes(message.message_type) &&
    isOptOut(message.message_text) &&
    !(
      recipient?.ownerId && /^cancel[.!\s]*$/i.test(message.message_text.trim())
    );
  const consent =
    fresh &&
    recipient &&
    timestamp &&
    timestamp >= recipient.verifiedAt &&
    message.message_type === "text"
      ? hostedConsentCommand(message.message_text)
      : null;
  const boundTurn = fresh && recipient && !recipient.revokedAt;
  const id = await persistEvent(tx, {
    accountId: account.id,
    workspaceId: account.workspaceId,
    recipientId: recipient?.id,
    providerId: message.provider_message_id,
    kind: "message",
    phone,
    providerTimestamp: timestamp,
    digest: digest(message),
    payload: message,
    state: stop || consent ? "applied" : boundTurn ? "pending" : "held",
    resultCode: consent
      ? "EXPLICIT_OPT_IN"
      : stop
        ? "STOP_RECORDED"
        : boundTurn
          ? undefined
          : "INTAKE_HELD",
  });
  if (id && consent && recipient) {
    await tx.insert(whatsappConsentGrants).values({
      eventId: id,
      accountId: account.id,
      workspaceId: account.workspaceId,
      recipientId: recipient.id,
      category: consent,
    });
    // STOP remains in the new ledger. Clearing the convenience timestamp
    // permits intake; only category-specific grants after STOP permit a reply.
    if (recipient.revokedAt && timestamp && timestamp > recipient.revokedAt)
      await tx
        .update(whatsappRecipients)
        .set({ revokedAt: null })
        .where(eq(whatsappRecipients.id, recipient.id));
  }
  if (
    id &&
    boundTurn &&
    recipient?.ownerId &&
    ["image", "document"].includes(message.message_type)
  ) {
    // A newer photo invalidates any older, still-queued owner review reply.
    await tx
      .update(whatsappDeliveries)
      .set({ state: "blocked" })
      .where(
        and(
          eq(whatsappDeliveries.accountId, account.id),
          eq(whatsappDeliveries.recipientId, recipient.id),
          eq(whatsappDeliveries.kind, "reply"),
          eq(whatsappDeliveries.state, "queued"),
          sql`exists (select 1 from ${whatsappEvents}
        where ${whatsappEvents.id} = ${whatsappDeliveries.sourceEventId}
          and ${whatsappEvents.ownerReview} is not null)`,
        ),
      );
  }
  if (id && stop) {
    await tx
      .insert(whatsappSuppressions)
      .values({ accountId: account.id, phone, eventId: id })
      .onConflictDoUpdate({
        target: [whatsappSuppressions.accountId, whatsappSuppressions.phone],
        set: { eventId: id, suppressedAt: sql`clock_timestamp()` },
      });
    await tx
      .update(whatsappRecipients)
      .set({
        revokedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(whatsappRecipients.accountId, account.id),
          eq(whatsappRecipients.phone, phone),
        ),
      );
    await tx
      .update(whatsappDeliveries)
      .set({ state: "blocked" })
      .where(
        and(
          eq(whatsappDeliveries.accountId, account.id),
          eq(whatsappDeliveries.state, "queued"),
          sql`exists (select 1 from ${whatsappRecipients} where ${whatsappRecipients.id} = ${whatsappDeliveries.recipientId} and ${whatsappRecipients.phone} = ${phone})`,
        ),
      );
  }
}

async function persistStatus(
  tx: HostedTx,
  account: Account,
  observed: MetaStatus,
) {
  // The provider identity, phone and status are stable. Optional callback
  // metadata is kept in the payload but doesn't create a second observation.
  const { messageId, phone, status } = observed;
  await persistEvent(tx, {
    accountId: account.id,
    workspaceId: account.workspaceId,
    providerId: messageId,
    kind: "status",
    status,
    phone,
    digest: digest({ messageId, phone, status }),
    payload: observed,
    state: "pending",
  });
}

export function createHostedWhatsAppWebhook(
  transaction: Transaction,
  { appSecret, verifyToken }: { appSecret: string; verifyToken: string },
) {
  const response = (error: string, status: number) =>
    Response.json({ error }, { status, headers });
  return async (request: Request) => {
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const challenge = params.get("hub.challenge") ?? "";
      if (
        params.get("hub.mode") !== "subscribe" ||
        !/^\d{1,32}$/.test(challenge) ||
        !safeEqual(params.get("hub.verify_token") ?? "", verifyToken)
      )
        return response("Forbidden", 403);
      return new Response(challenge, { headers });
    }
    if (request.method !== "POST") return response("Method not allowed", 405);

    let events: ReturnType<typeof envelope.parse>;
    try {
      const body = await rawBody(request);
      if (
        !verifyMetaSignature(
          body,
          request.headers.get("x-hub-signature-256"),
          appSecret,
        )
      )
        return response("Invalid signature", 403);
      events = envelope.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)),
      );
    } catch (error) {
      if (error instanceof BodyTooLarge)
        return response("Request too large", 413);
      return response("Invalid webhook", 400);
    }

    try {
      await transaction(async (tx) => {
        const [clock] = await tx.execute<{ now: Date | string }>(
          sql`select clock_timestamp() as now`,
        );
        const now = new Date(clock.now);
        for (const entry of events.entry) {
          for (const change of entry.changes) {
            if (change.field !== "messages") continue;
            const phoneId = change.value.metadata?.phone_number_id;
            if (!phoneId) throw new IntakeUnavailable();
            const [account] = await tx
              .select()
              .from(whatsappAccounts)
              .where(
                and(
                  eq(whatsappAccounts.wabaId, entry.id),
                  eq(whatsappAccounts.phoneNumberId, phoneId),
                  eq(whatsappAccounts.intakeEnabled, true),
                ),
              )
              .for("share");
            if (!account) throw new IntakeUnavailable();
            const messages = (change.value.messages ?? []).map((message) => ({
              ...message,
              timestamp:
                typeof message.timestamp === "string" &&
                /^[1-9]\d{0,9}$/.test(message.timestamp)
                  ? message.timestamp
                  : undefined,
            }));
            const scoped = {
              object: events.object,
              entry: [
                {
                  id: entry.id,
                  changes: [
                    { ...change, value: { ...change.value, messages } },
                  ],
                },
              ],
            };
            const inbound = parseMetaMessages(scoped, phoneId, entry.id);
            const statuses = parseMetaStatuses(scoped, phoneId, entry.id);
            if (
              inbound.length !== messages.length ||
              statuses.length !== (change.value.statuses?.length ?? 0)
            )
              throw new InvalidCallback();
            for (const [index, message] of inbound.entries()) {
              const source: Record<string, unknown> | undefined =
                messages[index];
              const media = source?.[message.message_type];
              const sha =
                media && typeof media === "object" && "sha256" in media
                  ? media.sha256
                  : null;
              await persistMessage(
                tx,
                account,
                {
                  ...message,
                  ...(typeof sha === "string" && sha.length <= 64
                    ? { media_sha256: sha }
                    : {}),
                },
                now,
              );
            }
            for (const status of statuses)
              await persistStatus(tx, account, status);
          }
        }
      });
      return Response.json({ received: true }, { headers });
    } catch (error) {
      if (error instanceof InvalidCallback)
        return response("Invalid webhook event", 400);
      if (error instanceof CallbackConflict)
        return response("Callback identity conflict", 409);
      return response("Webhook unavailable", 503);
    }
  };
}
