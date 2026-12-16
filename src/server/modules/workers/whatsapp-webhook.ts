import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  offlineDirectionEvidence,
  OFFLINE_CANCEL_REPLY,
  OFFLINE_CONFIRMATION_REPLY,
  OFFLINE_SUPPLIER_REPLY_INPUT,
} from "../../../../ai/offline-invoice-review.mjs";
import {
  isOptOut,
  parseMetaMessages,
  parseMetaStatuses,
  verifyMetaSignature,
} from "../../../../automation/whatsapp/meta-callback.mjs";
import {
  fixtureInvoiceActionsEnabled,
  workerDatabaseUrl,
  workerEnabled,
  type WorkerEnv,
} from "./config";
import { fixtureCustomerInvoiceNumber } from "./customer-status";
import { openWorkerDatabase, type WorkerTx } from "./db";
import { enqueueInbound } from "./inbound";
import {
  fixtureInvoiceCommand,
  fixtureReminderReply,
  type InvoiceCommand,
} from "./invoice-command";
import { knownInvoiceReply } from "./invoice-context";
import { fixtureOwnerBinding, suppressFixturePhone } from "./recipient-scope";
import { isFixtureCorrection } from "./review-controls";
import { outbox, recipients, retainedQueue } from "./schema";

const configSchema = z.object({
  NEWAPP_WHATSAPP_APP_SECRET: z.string().min(32),
  NEWAPP_WHATSAPP_VERIFY_TOKEN: z.string().min(32),
  NEWAPP_WHATSAPP_WABA_ID: z.string().regex(/^\d{1,32}$/),
  NEWAPP_WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d{1,32}$/),
  NEWAPP_WHATSAPP_FIXTURE_WORKSPACE_ID: z.uuid(),
});
const mediaTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const maxBody = 256 * 1024;
const headers = { "Cache-Control": "no-store" };

export class BodyTooLarge extends Error {}
export async function rawBody(request: Request) {
  if (Number(request.headers.get("content-length")) > maxBody)
    throw new BodyTooLarge();
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(parts, size);
      size += value.byteLength;
      if (size > maxBody) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function equalToken(actual: string, expected: string) {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const eventKey = (...identity: string[]) => {
  const hash = digest(identity);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

async function recipientForPhone(
  tx: WorkerTx,
  workspaceId: string,
  phone: string,
) {
  const [recipient] = await tx
    .select()
    .from(recipients)
    .where(
      and(
        eq(recipients.workspaceId, workspaceId),
        eq(recipients.fixturePhone, phone),
      ),
    );
  return recipient;
}

type Messages = ReturnType<typeof parseMetaMessages>;
type Statuses = ReturnType<typeof parseMetaStatuses>;

function fixtureReviewChoice(text: string) {
  if (offlineDirectionEvidence(text)) return "issued";
  if (OFFLINE_SUPPLIER_REPLY_INPUT.test(text)) return "supplier";
  if (OFFLINE_CANCEL_REPLY.test(text)) return "cancel";
  return null;
}

async function acceptCallbacks(
  tx: WorkerTx,
  workspaceId: string,
  phoneId: string,
  messages: Messages,
  statuses: Statuses,
  invoiceActions: boolean,
) {
  for (const message of messages) {
    const recipient = await recipientForPhone(
      tx,
      workspaceId,
      message.sender_phone,
    );
    const text =
      message.message_type === "text" ? message.message_text.trim() : "";
    const ownerBinding =
      recipient && (await fixtureOwnerBinding(tx, recipient));
    const owner = ownerBinding?.active === true;
    // A verified owner binding makes bare cancel ambiguous even during a ban.
    // STOP and other explicit opt-outs apply phone-wide.
    const stop =
      isOptOut(text) && !(ownerBinding && /^cancel[.!\s]*$/i.test(text));
    if (stop)
      await suppressFixturePhone(
        tx,
        message.sender_phone,
        message.provider_message_id,
      );
    if (!recipient) continue;
    const [retained] = await tx
      .select({ recipientId: retainedQueue.recipientId })
      .from(retainedQueue)
      .where(
        and(
          eq(retainedQueue.workspaceId, workspaceId),
          eq(retainedQueue.direction, "inbound"),
          eq(retainedQueue.sourceKey, message.provider_message_id),
        ),
      );
    if (retained) {
      if (retained.recipientId !== recipient.id)
        throw new Error("INBOUND_IDEMPOTENCY_CONFLICT");
      continue;
    }
    const identity = {
      workspaceId,
      recipientId: recipient.id,
      key: eventKey(phoneId, "inbound", message.provider_message_id),
      callbackDigest: digest(message),
      providerTimestamp: message.provider_timestamp
        ? new Date(message.provider_timestamp)
        : null,
    };
    if (stop) {
      await enqueueInbound(tx, { ...identity, kind: "opt_out" });
      continue;
    }
    const mediaId = message.media_id;
    const mediaType = message.media_mime_type;
    if (
      owner &&
      (message.message_type === "image" ||
        message.message_type === "document") &&
      mediaId &&
      mediaId.length <= 256 &&
      mediaType &&
      mediaTypes.has(mediaType)
    ) {
      await enqueueInbound(tx, {
        ...identity,
        kind: "invoice_review",
        mediaId,
        mediaType,
      });
    } else {
      if (invoiceActions && message.message_type === "text") {
        const contextId = message.reply_context_id ?? undefined;
        const command = fixtureInvoiceCommand(text, contextId);
        let action: InvoiceCommand | null = null;
        if (owner) {
          if (
            contextId &&
            (/^yes$/i.test(text) ||
              /^DELETE [A-Za-z0-9][A-Za-z0-9/_.-]{0,99}$/.test(text) ||
              OFFLINE_CANCEL_REPLY.test(text)) &&
            (await knownInvoiceReply(tx, identity, contextId))
          ) {
            action = {
              kind: "invoice_decision",
              accepted: !OFFLINE_CANCEL_REPLY.test(text),
              contextId,
              confirmation: text,
            };
          } else action = command;
        } else if (recipient.customerId) {
          action =
            command?.kind === "invoice_command" &&
            command.request.action === "status"
              ? command
              : contextId
                ? fixtureReminderReply(text, contextId)
                : null;
        }
        if (action) {
          await enqueueInbound(tx, {
            ...identity,
            kind: "invoice_command",
            actionInput: action,
          });
          continue;
        }
      }
      const reviewChoice = owner ? fixtureReviewChoice(text) : null;
      if (reviewChoice) {
        await enqueueInbound(tx, {
          ...identity,
          kind: "review_choice",
          reviewChoice,
        });
        continue;
      }
      if (owner) {
        const context = message.reply_context_id
          ? { contextId: message.reply_context_id }
          : {};
        if (message.message_type === "interactive" && message.interactionId) {
          await enqueueInbound(tx, {
            ...identity,
            kind: "review_action",
            actionInput: {
              kind: "button",
              id: message.interactionId,
              ...context,
            },
          });
          continue;
        }
        if (OFFLINE_CONFIRMATION_REPLY.test(text)) {
          await enqueueInbound(tx, {
            ...identity,
            kind: "review_action",
            actionInput: { kind: "confirm", ...context },
          });
          continue;
        }
        if (isFixtureCorrection(text)) {
          await enqueueInbound(tx, {
            ...identity,
            kind: "review_action",
            actionInput: { kind: "correction", text, ...context },
          });
          continue;
        }
      } else if (recipient.customerId) {
        const invoiceNumber = fixtureCustomerInvoiceNumber(text);
        if (invoiceNumber) {
          await enqueueInbound(tx, {
            ...identity,
            kind: "customer_status",
            actionInput: { kind: "customer_status", invoiceNumber },
          });
          continue;
        }
      }
      await enqueueInbound(tx, {
        ...identity,
        kind: /^ping$/i.test(text) ? "ping" : "unsupported",
      });
    }
  }
  for (const status of statuses) {
    // Real provider IDs cannot observe a receipt from the fixture ledger.
    const id = z
      .uuid()
      .safeParse(status.messageId.match(/^fixture-wamid\.(.+)$/)?.[1]);
    if (!id.success) continue;
    const recipient = await recipientForPhone(tx, workspaceId, status.phone);
    if (!recipient) continue;
    const recipientId = recipient.id;
    const [job] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(
          eq(outbox.workspaceId, workspaceId),
          eq(outbox.recipientId, recipientId),
          eq(outbox.id, id.data),
        ),
      );
    if (!job) continue;
    const identity = {
      workspaceId,
      recipientId,
      key: eventKey(phoneId, "status", status.messageId, status.status),
      callbackDigest: digest(status),
    };
    await enqueueInbound(tx, {
      ...identity,
      kind: "delivery_observed",
      outboxId: job.id,
      deliveryStatus: status.status,
    });
  }
}

const rejected = (error: string, status: number) =>
  Response.json({ error }, { status, headers });

export async function handleTestWhatsAppWebhook(
  request: Request,
  env: WorkerEnv,
) {
  if (env.NEWAPP_WHATSAPP_WEBHOOK !== "true" || !workerEnabled("inbound", env))
    return rejected("Not found", 404);
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) return rejected("Webhook unavailable", 503);
  try {
    workerDatabaseUrl(env);
  } catch {
    return rejected("Webhook unavailable", 503);
  }
  const config = parsed.data;
  if (request.method === "GET") {
    const query = new URL(request.url).searchParams;
    const challenge = query.get("hub.challenge") ?? "";
    if (
      query.get("hub.mode") !== "subscribe" ||
      !/^\d{1,32}$/.test(challenge) ||
      !equalToken(
        query.get("hub.verify_token") ?? "",
        config.NEWAPP_WHATSAPP_VERIFY_TOKEN,
      )
    )
      return rejected("Forbidden", 403);
    return new Response(challenge, { headers });
  }
  if (request.method !== "POST") return rejected("Method not allowed", 405);

  let messages: Messages;
  let statuses: Statuses;
  try {
    const body = await rawBody(request);
    if (
      !verifyMetaSignature(
        body,
        request.headers.get("x-hub-signature-256"),
        config.NEWAPP_WHATSAPP_APP_SECRET,
      )
    )
      return rejected("Invalid signature", 403);
    const payload: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
    messages = parseMetaMessages(
      payload,
      config.NEWAPP_WHATSAPP_PHONE_NUMBER_ID,
      config.NEWAPP_WHATSAPP_WABA_ID,
    );
    statuses = parseMetaStatuses(
      payload,
      config.NEWAPP_WHATSAPP_PHONE_NUMBER_ID,
      config.NEWAPP_WHATSAPP_WABA_ID,
    );
  } catch (error) {
    if (
      error instanceof BodyTooLarge ||
      (error instanceof Error && "status" in error && error.status === 413)
    )
      return rejected("Request too large", 413);
    return rejected("Invalid webhook", 400);
  }
  try {
    if (messages.length || statuses.length) {
      const { db, close } = openWorkerDatabase(env);
      try {
        await db.transaction((tx) =>
          acceptCallbacks(
            tx,
            config.NEWAPP_WHATSAPP_FIXTURE_WORKSPACE_ID,
            config.NEWAPP_WHATSAPP_PHONE_NUMBER_ID,
            messages,
            statuses,
            fixtureInvoiceActionsEnabled(env),
          ),
        );
      } finally {
        await close();
      }
    }
    return Response.json({ received: true }, { headers });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "INBOUND_IDEMPOTENCY_CONFLICT"
    )
      return rejected("Callback identity conflict", 409);
    return rejected("Webhook unavailable", 503);
  }
}
