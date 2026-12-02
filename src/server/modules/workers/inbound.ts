import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { extractInvoiceOffline } from "../../../../ai/extraction.mjs";
import {
  correctOfflineReview,
  offlineReviewClarification,
  offlineReviewDraft,
  type OfflineInvoiceReview,
} from "../../../../ai/offline-invoice-review.mjs";
import { OFFLINE_SUPPLIER_REPLY } from "../../../../automation/whatsapp/public-reply-copy.mjs";
import type { WorkerDb, WorkerTx } from "./db";
import { enqueueReply } from "./dispatch";
import { inbox, mediaFixtures, outbox, receipts, recipients } from "./schema";

const clock = sql`clock_timestamp()`;
const reviewKinds = sql`('invoice_review','review_choice')`;
const earlierReview = alias(inbox, "earlier_review");
const earlierInScope = and(
  eq(earlierReview.workspaceId, inbox.workspaceId),
  eq(earlierReview.recipientId, inbox.recipientId),
  sql`${earlierReview.kind} in ${reviewKinds}`,
  sql`(${earlierReview.createdAt}, ${earlierReview.id}) < (${inbox.createdAt}, ${inbox.id})`,
);

type Event = Pick<
  typeof inbox.$inferInsert,
  "workspaceId" | "recipientId" | "key" | "callbackDigest"
> &
  (
    | {
        kind: "delivery_observed";
        outboxId: string;
        mediaId?: never;
        mediaType?: never;
        reviewChoice?: never;
      }
    | {
        kind: "invoice_review";
        mediaId: string;
        mediaType: string;
        outboxId?: never;
        reviewChoice?: never;
      }
    | {
        kind: "review_choice";
        reviewChoice: NonNullable<(typeof inbox.$inferInsert)["reviewChoice"]>;
        outboxId?: never;
        mediaId?: never;
        mediaType?: never;
      }
    | {
        kind: "opt_out" | "ping" | "unsupported";
        outboxId?: never;
        mediaId?: never;
        mediaType?: never;
        reviewChoice?: never;
      }
  );

async function revoke(
  tx: WorkerTx,
  event: Pick<Event, "workspaceId" | "recipientId">,
) {
  await tx
    .update(recipients)
    .set({ revokedAt: clock })
    .where(
      and(
        eq(recipients.workspaceId, event.workspaceId),
        eq(recipients.id, event.recipientId),
        isNull(recipients.revokedAt),
      ),
    );
}

export async function enqueueInbound(tx: WorkerTx, event: Event) {
  const [inserted] = await tx
    .insert(inbox)
    .values({ ...event, createdAt: clock })
    .onConflictDoNothing({ target: [inbox.workspaceId, inbox.key] })
    .returning({ id: inbox.id });
  if (inserted) {
    // Preserve the legacy ordering: persist revocation before acknowledging
    // an opt-out. A drain can run later without opening a send window.
    if (event.kind === "opt_out") await revoke(tx, event);
    return inserted.id;
  }
  const [existing] = await tx
    .select()
    .from(inbox)
    .where(
      and(eq(inbox.workspaceId, event.workspaceId), eq(inbox.key, event.key)),
    );
  if (
    !existing ||
    existing.recipientId !== event.recipientId ||
    existing.kind !== event.kind ||
    existing.outboxId !== (event.outboxId ?? null) ||
    existing.callbackDigest !== (event.callbackDigest ?? null) ||
    existing.mediaId !== (event.mediaId ?? null) ||
    existing.mediaType !== (event.mediaType ?? null) ||
    existing.reviewChoice !== (event.reviewChoice ?? null)
  )
    throw new Error("INBOUND_IDEMPOTENCY_CONFLICT");
  return existing.id;
}

async function observeDelivery(tx: WorkerTx, event: typeof inbox.$inferSelect) {
  if (!event.outboxId) return false;
  const [job] = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.id, event.outboxId),
        eq(outbox.workspaceId, event.workspaceId),
        eq(outbox.recipientId, event.recipientId),
        eq(outbox.state, "sent"),
      ),
    );
  if (!job) return false;

  const [receipt] = await tx
    .update(receipts)
    .set({
      observedAt: sql`coalesce(${receipts.observedAt}, clock_timestamp())`,
    })
    .where(eq(receipts.outboxId, job.id))
    .returning({ id: receipts.outboxId });
  return Boolean(receipt);
}

async function reviewFixtureInvoice(
  tx: WorkerTx,
  event: typeof inbox.$inferSelect,
) {
  if (!event.mediaId || !event.mediaType) return "FIXTURE_MEDIA_UNAVAILABLE";
  const [media] = await tx
    .select()
    .from(mediaFixtures)
    .where(
      and(
        eq(mediaFixtures.workspaceId, event.workspaceId),
        eq(mediaFixtures.recipientId, event.recipientId),
        eq(mediaFixtures.mediaId, event.mediaId),
        eq(mediaFixtures.mimeType, event.mediaType),
      ),
    );
  if (!media) return "FIXTURE_MEDIA_UNAVAILABLE";
  let invoiceReview: OfflineInvoiceReview;
  let replyText: string;
  try {
    const extracted = await extractInvoiceOffline({
      bytes: media.bytes,
      mimeType: media.mimeType,
      deadlineAt: Date.now() + 18_000,
    });
    invoiceReview = offlineReviewDraft(extracted, event.id);
    replyText = offlineReviewClarification(invoiceReview);
  } catch {
    return "OFFLINE_REVIEW_UNAVAILABLE";
  }
  if (!(await fixtureReviewConsent(tx, event))) return "CONSENT_UNVERIFIED";
  await queueReviewReply(tx, event, invoiceReview, replyText);
  return null;
}

async function fixtureReviewConsent(
  tx: WorkerTx,
  event: Pick<Event, "workspaceId" | "recipientId">,
  requireOwner = false,
) {
  const [recipient] = await tx
    .select({ id: recipients.id })
    .from(recipients)
    .where(
      and(
        eq(recipients.workspaceId, event.workspaceId),
        eq(recipients.id, event.recipientId),
        isNull(recipients.revokedAt),
        sql`${recipients.consentedAt} <= clock_timestamp()`,
        requireOwner ? eq(recipients.fixtureReviewOwner, true) : undefined,
      ),
    )
    .for("share");
  return Boolean(recipient);
}

async function queueReviewReply(
  tx: WorkerTx,
  event: typeof inbox.$inferSelect,
  invoiceReview: OfflineInvoiceReview,
  replyText: string,
) {
  await tx
    .update(inbox)
    .set({ invoiceReview, replyText })
    .where(eq(inbox.id, event.id));
  await enqueueReply(tx, {
    workspaceId: event.workspaceId,
    recipientId: event.recipientId,
    key: event.id,
  });
}

async function applyFixtureReviewChoice(
  tx: WorkerTx,
  event: typeof inbox.$inferSelect,
) {
  if (!(await fixtureReviewConsent(tx, event, true)))
    return "CONSENT_UNVERIFIED";
  const [previous] = await tx
    .select({ invoiceReview: earlierReview.invoiceReview })
    .from(earlierReview)
    .innerJoin(inbox, eq(inbox.id, event.id))
    .where(
      and(
        earlierInScope,
        // An unreadable new photo still supersedes the preceding review.
        or(
          eq(earlierReview.kind, "invoice_review"),
          isNotNull(earlierReview.invoiceReview),
        ),
      ),
    )
    .orderBy(desc(earlierReview.createdAt), desc(earlierReview.id))
    .limit(1);
  const draft = previous?.invoiceReview;
  if (!draft) return "FIXTURE_REVIEW_UNAVAILABLE";

  let next = draft;
  let message: string | undefined;
  if (draft.stage !== "canceled") {
    if (event.reviewChoice === "issued") {
      next =
        correctOfflineReview(draft, "Issued by me", {
          parseCorrection: () => null,
          messageId: event.id,
        }) ?? draft;
    } else {
      next = { ...draft, stage: "canceled" };
      message =
        event.reviewChoice === "supplier"
          ? OFFLINE_SUPPLIER_REPLY
          : "Invoice review canceled. Nothing was saved.";
    }
  }
  await queueReviewReply(
    tx,
    event,
    next,
    message ?? offlineReviewClarification(next),
  );
  return null;
}

export async function processInboundOne(db: WorkerDb) {
  return db.transaction(async (tx) => {
    const [event] = await tx
      .select()
      .from(inbox)
      .where(
        and(
          eq(inbox.state, "queued"),
          or(
            sql`${inbox.kind} not in ${reviewKinds}`,
            // SKIP LOCKED can advance other recipients, never overtake an
            // earlier queued photo or choice for this recipient.
            notExists(
              tx
                .select({ id: earlierReview.id })
                .from(earlierReview)
                .where(and(earlierInScope, eq(earlierReview.state, "queued"))),
            ),
          ),
        ),
      )
      .orderBy(asc(inbox.createdAt), asc(inbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!event) return "idle";

    let errorCode: string | null = null;
    switch (event.kind) {
      case "opt_out":
        await revoke(tx, event);
        break;
      case "delivery_observed":
        if (!(await observeDelivery(tx, event))) errorCode = "UNPROVEN_RECEIPT";
        break;
      case "unsupported":
        errorCode = "UNSUPPORTED_EVENT";
        break;
      case "invoice_review":
        errorCode = await reviewFixtureInvoice(tx, event);
        break;
      case "review_choice":
        errorCode = await applyFixtureReviewChoice(tx, event);
        break;
      case "ping":
        break;
    }
    const state = errorCode ? "review" : "done";
    await tx
      .update(inbox)
      .set({ state, errorCode, finishedAt: clock })
      .where(eq(inbox.id, event.id));
    return state;
  });
}
