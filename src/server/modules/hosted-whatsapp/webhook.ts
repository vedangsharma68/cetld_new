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
  lockWhatsAppPhone,
  whatsAppRecipientBinding,
  type HostedTx,
} from "./scope";

const rawMessage = z
  .object({ timestamp: z.unknown().optional() })
  .passthrough();
const providerNumber = z.string().regex(/^\d{1,32}$/);
const envelope = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.unknown()),
});
const entryShape = z.object({
  id: providerNumber,
  changes: z.array(z.unknown()),
});
const changeShape = z.object({ field: z.string(), value: z.unknown() });
const callbackValue = z.object({
  metadata: z.object({ phone_number_id: providerNumber }),
  messages: z.unknown().optional(),
  statuses: z.unknown().optional(),
});
const callbackItems = z.array(z.unknown()).default([]);
const headers = { "Cache-Control": "no-store" };
const transactionBatchSize = 100;
class CallbackConflict extends Error {}

type Account = typeof whatsappAccounts.$inferSelect;
type ProviderEvent = typeof whatsappEvents.$inferInsert;
type MetaMessage = ReturnType<typeof parseMetaMessages>[number] & {
  media_sha256?: string;
};
type MetaStatus = ReturnType<typeof parseMetaStatuses>[number];
type BatchTx = HostedTx & {
  transaction<T>(run: (tx: HostedTx) => Promise<T>): Promise<T>;
};
type Transaction = <T>(run: (tx: BatchTx) => Promise<T>) => Promise<T>;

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
  const binding = await whatsAppRecipientBinding(
    tx,
    account.id,
    account.workspaceId,
    phone,
  );
  const recipient = binding?.active ? binding.recipient : null;
  const timestamp = message.provider_timestamp
    ? new Date(message.provider_timestamp)
    : null;
  const fresh =
    timestamp &&
    timestamp <= now &&
    timestamp >= account.intakeSince &&
    timestamp.valueOf() > now.valueOf() - 86400000;
  // A ban blocks owner actions without turning bare cancel into a phone opt-out.
  const stop =
    (!timestamp || (timestamp >= account.intakeSince && timestamp <= now)) &&
    ["text", "button"].includes(message.message_type) &&
    isOptOut(message.message_text) &&
    !(
      binding?.recipient.ownerId &&
      /^cancel[.!\s]*$/i.test(message.message_text.trim())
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

type Callback = { wabaId: string; phoneId: string } & (
  | { kind: "binding" }
  | { kind: "message"; message: MetaMessage }
  | { kind: "status"; observed: MetaStatus }
);

function callbackItemsFrom(events: z.infer<typeof envelope>) {
  const items: Callback[] = [];
  let invalid = false;
  for (const entryInput of events.entry) {
    const entry = entryShape.safeParse(entryInput);
    if (!entry.success) {
      invalid = true;
      continue;
    }
    for (const changeInput of entry.data.changes) {
      const change = changeShape.safeParse(changeInput);
      if (!change.success) {
        invalid = true;
        continue;
      }
      if (change.data.field !== "messages") continue;
      const value = callbackValue.safeParse(change.data.value);
      if (!value.success) {
        invalid = true;
        continue;
      }
      const wabaId = entry.data.id;
      const phoneId = value.data.metadata.phone_number_id;
      const before = items.length;
      const scoped = (fields: {
        messages?: unknown[];
        statuses?: unknown[];
      }) => ({
        object: events.object,
        entry: [
          {
            id: wabaId,
            changes: [
              {
                field: "messages",
                value: { metadata: { phone_number_id: phoneId }, ...fields },
              },
            ],
          },
        ],
      });
      const messages = callbackItems.safeParse(value.data.messages);
      const statuses = callbackItems.safeParse(value.data.statuses);
      invalid ||= !messages.success || !statuses.success;
      for (const input of messages.data ?? []) {
        const raw = rawMessage.safeParse(input);
        if (!raw.success) {
          invalid = true;
          continue;
        }
        const source = raw.data;
        try {
          const [message] = parseMetaMessages(
            scoped({
              messages: [
                {
                  ...source,
                  timestamp:
                    typeof source.timestamp === "string" &&
                    /^[1-9]\d{0,9}$/.test(source.timestamp)
                      ? source.timestamp
                      : undefined,
                },
              ],
            }),
            phoneId,
            wabaId,
          );
          if (!message) {
            invalid = true;
            continue;
          }
          const media = source[message.message_type];
          const sha =
            media && typeof media === "object" && "sha256" in media
              ? media.sha256
              : null;
          items.push({
            kind: "message",
            wabaId,
            phoneId,
            message: {
              ...message,
              ...(typeof sha === "string" && sha.length <= 64
                ? { media_sha256: sha }
                : {}),
            },
          });
        } catch {
          invalid = true;
        }
      }
      for (const input of statuses.data ?? []) {
        if (!input || typeof input !== "object") {
          invalid = true;
          continue;
        }
        try {
          const [observed] = parseMetaStatuses(
            scoped({ statuses: [input] }),
            phoneId,
            wabaId,
          );
          if (observed)
            items.push({ kind: "status", wabaId, phoneId, observed });
          else invalid = true;
        } catch {
          invalid = true;
        }
      }
      if (items.length === before)
        items.push({ kind: "binding", wabaId, phoneId });
    }
  }
  return { items, invalid };
}

async function persistCallbackBatch(tx: BatchTx, items: Callback[]) {
  const [clock] = await tx.execute<{ now: Date | string }>(
    sql`select clock_timestamp() as now`,
  );
  const now = new Date(clock.now);
  const accounts = new Map<string, Account | null>();
  let rejection = 0;
  for (const event of items) {
    const key = event.wabaId + ":" + event.phoneId;
    let account = accounts.get(key);
    if (account === undefined) {
      [account] = await tx
        .select()
        .from(whatsappAccounts)
        .where(
          and(
            eq(whatsappAccounts.wabaId, event.wabaId),
            eq(whatsappAccounts.phoneNumberId, event.phoneId),
            eq(whatsappAccounts.intakeEnabled, true),
          ),
        )
        .for("share");
      accounts.set(key, account ?? null);
    }
    if (!account) {
      rejection = 503;
      continue;
    }
    if (event.kind === "binding") continue;
    try {
      await tx.transaction((item) =>
        event.kind === "message"
          ? persistMessage(item, account, event.message, now)
          : persistStatus(item, account, event.observed),
      );
    } catch (error) {
      rejection = Math.max(
        rejection,
        error instanceof CallbackConflict ? 409 : 503,
      );
    }
  }
  return rejection;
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

    // The signed raw-body limit bounds the request. Split database work so an
    // oversized provider array does not discard valid items, including STOP.
    const { items, invalid } = callbackItemsFrom(events);
    let rejected = invalid ? 400 : 0;
    for (
      let offset = 0;
      offset < items.length;
      offset += transactionBatchSize
    ) {
      try {
        const batch = items.slice(offset, offset + transactionBatchSize);
        rejected = Math.max(
          rejected,
          await transaction((tx) => persistCallbackBatch(tx, batch)),
        );
      } catch {
        // Other chunks can still commit. Retries deduplicate committed items.
        rejected = 503;
      }
    }
    if (rejected === 503) return response("Webhook unavailable", 503);
    if (rejected === 409) return response("Callback identity conflict", 409);
    if (rejected === 400) return response("Invalid webhook event", 400);
    return Response.json({ received: true }, { headers });
  };
}
