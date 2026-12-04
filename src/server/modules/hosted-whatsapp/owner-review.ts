import "server-only";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  whatsappDeliveries,
  whatsappEvents,
  type whatsappAccounts,
  type HostedOwnerReview,
} from "@/server/db/schema";
import {
  correctOfflineReview,
  offlineDirectionEvidence,
  OFFLINE_CANCEL_REPLY,
  OFFLINE_CONFIRMATION_REPLY,
  OFFLINE_SUPPLIER_REPLY_INPUT,
  resolveOfflineReview,
} from "../../../../ai/offline-invoice-review.mjs";
import {
  OFFLINE_EDIT_PROMPTS,
  OFFLINE_REVIEW_LIST_LABEL,
  OFFLINE_SUPPLIER_REPLY,
} from "../../../../automation/whatsapp/public-reply-copy.mjs";
import {
  fixtureButtonDecision,
  parseFixtureCorrection,
  renderFixtureReview,
  reviewLifetimeMs,
  visibleFixtureReview,
} from "../workers/review-controls";
import {
  admitHostedFrame,
  authorizedHostedService,
  hostedFrameDigest,
  hostedPayload,
  insertHostedReply,
} from "./delivery";
import { hostedClock } from "./control";
import type { HostedTx } from "./scope";

type Account = typeof whatsappAccounts.$inferSelect;
type Event = typeof whatsappEvents.$inferSelect;
type ReviewInput = Pick<HostedOwnerReview, "draft" | "media">;
export const hostedMediaPredicate = sql<boolean>`${whatsappEvents.payload}->>'message_type' in ('image','document')`;

function recipientTurn(event: Event) {
  return and(
    eq(whatsappEvents.accountId, event.accountId),
    eq(whatsappEvents.workspaceId, event.workspaceId),
    eq(whatsappEvents.recipientId, event.recipientId!),
    eq(whatsappEvents.kind, "message"),
    or(
      isNull(whatsappEvents.resultCode),
      ne(whatsappEvents.resultCode, "INTAKE_HELD"),
    ),
  );
}

export async function newerHostedMedia(tx: HostedTx, event: Event) {
  const [newer] = await tx
    .select({ id: whatsappEvents.id })
    .from(whatsappEvents)
    .where(
      and(
        recipientTurn(event),
        hostedMediaPredicate,
        isNotNull(whatsappEvents.providerTimestamp),
        sql`(${whatsappEvents.receivedAt},${whatsappEvents.id}) >
        (select current_turn.received_at, current_turn.id from ${whatsappEvents} as current_turn where current_turn.id = ${event.id})`,
      ),
    )
    .limit(1);
  return !!newer;
}

async function currentReview(tx: HostedTx, event: Event) {
  const [prior] = await tx
    .select()
    .from(whatsappEvents)
    .where(
      and(
        recipientTurn(event),
        sql`(${whatsappEvents.receivedAt},${whatsappEvents.id}) <
        (select current_turn.received_at, current_turn.id from ${whatsappEvents} as current_turn where current_turn.id = ${event.id})`,
        or(hostedMediaPredicate, isNotNull(whatsappEvents.ownerReview)),
      ),
    )
    .orderBy(desc(whatsappEvents.receivedAt), desc(whatsappEvents.id))
    .limit(1);
  return prior;
}

async function acceptedReference(
  tx: HostedTx,
  previous: Event,
  context: string | null,
  providerTimestamp: Date,
) {
  const [receipt] = await tx
    .select()
    .from(whatsappDeliveries)
    .where(
      and(
        eq(whatsappDeliveries.sourceEventId, previous.id),
        eq(whatsappDeliveries.workspaceId, previous.workspaceId),
        eq(whatsappDeliveries.accountId, previous.accountId),
        eq(whatsappDeliveries.recipientId, previous.recipientId!),
        inArray(whatsappDeliveries.state, ["accepted", "delivered", "read"]),
        isNotNull(whatsappDeliveries.acceptedAt),
        isNotNull(whatsappDeliveries.providerMessageId),
        context ? eq(whatsappDeliveries.providerMessageId, context) : undefined,
      ),
    )
    .for("share");
  if (
    !receipt?.acceptedAt ||
    providerTimestamp.getTime() <
      Math.floor(receipt.acceptedAt.getTime() / 1000) * 1000 ||
    hostedFrameDigest(receipt.frame) !== receipt.frameDigest ||
    receipt.admissionRevision !== expectedAdmissionRevision
  )
    return false;
  const frame = JSON.parse(receipt.frame);
  return (
    frame.to === previous.phone.slice(1) &&
    (frame.text?.body ?? frame.interactive?.body?.text) ===
      previous.ownerReview?.replyBody
  );
}

const reviewConfirmed =
  "Invoice review confirmed. The invoice is awaiting save.";
const reviewCanceled = "Invoice review canceled.";
const quoteInstruction = "\nQuote this message when replying by text.";
const editPrompts = Object.values(OFFLINE_EDIT_PROMPTS);

function renderOwnerFrame(
  event: Event,
  review: ReviewInput,
  expiresAt: Date,
  secret: string,
  message?: string,
) {
  const { replyText: rendered, replyButtons } = message
    ? { replyText: message, replyButtons: [] }
    : renderFixtureReview({
        id: event.id,
        workspaceId: event.workspaceId,
        phone: event.phone,
        expiresAt,
        secret,
        draft: review.draft,
      });
  const needsQuote = message
    ? editPrompts.includes(message)
    : !replyButtons.length;
  const replyText = needsQuote ? rendered + quoteInstruction : rendered;
  const payload = hostedPayload(
    event.phone,
    replyButtons.length
      ? {
          type: "interactive",
          interactive: {
            type: "list",
            body: { text: replyText },
            action: {
              button: OFFLINE_REVIEW_LIST_LABEL,
              sections: [{ rows: replyButtons }],
            },
          },
        }
      : { type: "text", text: { body: replyText, preview_url: false } },
  );
  return { replyText, replyButtons, payload };
}

async function admitOwnerReview(
  tx: HostedTx,
  account: Account,
  event: Event,
  review: ReviewInput,
  payload: Record<string, unknown>,
) {
  const fields = [
    ...Object.values(review.draft.invoice),
    ...Object.values(review.draft.printedEvidence ?? {}).map(
      ({ value }) => value,
    ),
  ]
    .filter(
      (value): value is string | number =>
        typeof value === "string" || typeof value === "number",
    )
    .map(String);
  return admitHostedFrame(tx, account, event.phone, payload, "owner", fields);
}

async function publishReview(
  tx: HostedTx,
  account: Account,
  event: Event,
  review: ReviewInput,
  expiresAt: Date,
  secret: string,
  consentEventId: string,
  message?: string,
  confirmed = false,
) {
  const { replyText, replyButtons, payload } = renderOwnerFrame(
    event,
    review,
    expiresAt,
    secret,
    message,
  );
  if (!(await admitOwnerReview(tx, account, event, review, payload)))
    return false;
  await insertHostedReply(tx, event, JSON.stringify(payload), consentEventId);
  await tx
    .update(whatsappEvents)
    .set({
      ownerReview: {
        ...review,
        replyBody: replyText,
        buttonIds: replyButtons.map(({ id }) => id),
        confirmed,
      },
      reviewExpiresAt: expiresAt,
    })
    .where(eq(whatsappEvents.id, event.id));
  return true;
}

export async function stageHostedOwnerReview(
  tx: HostedTx,
  account: Account,
  event: Event,
  secret: string,
  mediaReview?: ReviewInput,
) {
  const recipient = await authorizedHostedService(tx, account, event);
  if (!recipient?.ownerId || (await newerHostedMedia(tx, event))) return false;
  const now = await hostedClock(tx);
  if (mediaReview) {
    const expiry = new Date(event.receivedAt.getTime() + reviewLifetimeMs);
    return (
      expiry > now &&
      publishReview(
        tx,
        account,
        event,
        mediaReview,
        expiry,
        secret,
        recipient.consentEventId,
      )
    );
  }

  const previous = await currentReview(tx, event);
  const review = previous?.ownerReview;
  const expiresAt = previous?.reviewExpiresAt;
  if (
    !review ||
    !expiresAt ||
    expiresAt <= now ||
    review.confirmed ||
    review.draft.stage === "canceled"
  )
    return false;
  const context =
    typeof event.payload.reply_context_id === "string"
      ? event.payload.reply_context_id
      : null;
  const raw = event.payload.message_text;
  const text =
    event.payload.message_type === "text" && typeof raw === "string"
      ? raw.trim()
      : "";
  const button = event.payload.interactionId;
  const decision =
    event.payload.message_type === "interactive"
      ? typeof button === "string" && review.buttonIds.includes(button)
        ? fixtureButtonDecision(
            {
              id: previous.id,
              workspaceId: event.workspaceId,
              phone: event.phone,
              expiresAt,
              draft: review.draft,
              secret,
            },
            button,
          )
        : null
      : null;
  if (event.payload.message_type !== "text" && !decision) return false;
  if (
    (!decision && !context) ||
    !event.providerTimestamp ||
    !(await acceptedReference(tx, previous, context, event.providerTimestamp))
  )
    return false;

  if (decision === "confirm" || OFFLINE_CONFIRMATION_REPLY.test(text)) {
    if (
      resolveOfflineReview(review.draft).stage !== "proposal" ||
      review.draft.exactMoney !== true ||
      !visibleFixtureReview(
        review.draft,
        review.replyBody.endsWith(quoteInstruction)
          ? review.replyBody.slice(0, -quoteInstruction.length)
          : review.replyBody,
      )
    )
      return false;
    return publishReview(
      tx,
      account,
      event,
      review,
      expiresAt,
      secret,
      recipient.consentEventId,
      reviewConfirmed,
      true,
    );
  }
  if (
    decision === "edit_customer" ||
    decision === "edit_date" ||
    decision === "edit_amount"
  )
    return publishReview(
      tx,
      account,
      event,
      review,
      expiresAt,
      secret,
      recipient.consentEventId,
      OFFLINE_EDIT_PROMPTS[decision],
    );
  const supplier =
    decision === "received_from_supplier" ||
    OFFLINE_SUPPLIER_REPLY_INPUT.test(text);
  if (supplier || decision === "cancel" || OFFLINE_CANCEL_REPLY.test(text))
    return publishReview(
      tx,
      account,
      event,
      { ...review, draft: { ...review.draft, stage: "canceled" } },
      expiresAt,
      secret,
      recipient.consentEventId,
      supplier ? OFFLINE_SUPPLIER_REPLY : reviewCanceled,
    );
  const correction = decision === "issued_by_me" ? "Issued by me" : text;
  if (
    !offlineDirectionEvidence(correction) &&
    !parseFixtureCorrection(correction)
  )
    return false;
  const updated = correctOfflineReview(review.draft, correction, {
    messageId: event.id,
    parseCorrection: parseFixtureCorrection,
  });
  return (
    !!updated &&
    publishReview(
      tx,
      account,
      event,
      { ...review, draft: updated },
      expiresAt,
      secret,
      recipient.consentEventId,
    )
  );
}

// Rebuild the exact staged frame from the current scoped turn before taking a
// delivery lease. A fresher review or media turn invalidates an older reply.
export async function currentHostedOwnerReply(
  tx: HostedTx,
  account: Account,
  event: Event,
  secret: string,
) {
  const recipient = await authorizedHostedService(tx, account, event);
  const review = event.ownerReview;
  const expiresAt = event.reviewExpiresAt;
  if (
    !recipient?.ownerId ||
    !review ||
    !expiresAt ||
    expiresAt <= (await hostedClock(tx)) ||
    (await newerHostedMedia(tx, event))
  )
    return null;
  const [newer] = await tx
    .select({ id: whatsappEvents.id })
    .from(whatsappEvents)
    .where(
      and(
        recipientTurn(event),
        isNotNull(whatsappEvents.ownerReview),
        sql`(${whatsappEvents.receivedAt},${whatsappEvents.id}) >
        (select current_turn.received_at, current_turn.id from ${whatsappEvents} as current_turn where current_turn.id = ${event.id})`,
      ),
    )
    .limit(1);
  if (newer) return null;
  const standard = renderOwnerFrame(event, review, expiresAt, secret);
  const canned = review.confirmed
    ? [reviewConfirmed]
    : review.draft.stage === "canceled"
      ? [reviewCanceled, OFFLINE_SUPPLIER_REPLY]
      : editPrompts;
  const rendered =
    standard.replyText === review.replyBody
      ? standard
      : canned
          .map((reply) =>
            renderOwnerFrame(event, review, expiresAt, secret, reply),
          )
          .find((reply) => reply.replyText === review.replyBody);
  if (
    !rendered ||
    JSON.stringify(rendered.replyButtons.map(({ id }) => id)) !==
      JSON.stringify(review.buttonIds) ||
    !(await admitOwnerReview(tx, account, event, review, rendered.payload))
  )
    return null;
  return {
    frame: JSON.stringify(rendered.payload),
    consentEventId: recipient.consentEventId,
    recipientId: recipient.id,
    invoiceId: null,
  };
}
