import "server-only";
import { and, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { extractInvoiceOffline } from "../../../../ai/extraction.mjs";
import {
  correctOfflineReview,
  offlineReviewDraft,
  resolveOfflineReview,
  type OfflineInvoiceReview,
} from "../../../../ai/offline-invoice-review.mjs";
import {
  OFFLINE_EDIT_PROMPTS,
  OFFLINE_SUPPLIER_REPLY,
} from "../../../../automation/whatsapp/public-reply-copy.mjs";
import type { WorkerTx } from "./db";
import type { fixtureSaveOptions } from "./config";
import { enqueueReply } from "./dispatch";
import { fixtureFileFingerprint } from "./invoice-files";
import {
  assertFixtureDelivery,
  FixtureDeliveryUnavailable,
} from "./delivery-control";
import { preservePrintedMoney } from "./printed-money";
import { saveFixtureInvoice } from "./invoice-save";
import { fixtureAuthority } from "./recipient-scope";
import {
  fixtureButtonDecision,
  parseFixtureCorrection,
  renderFixtureReview,
  reviewLifetimeMs,
  visibleFixtureReview,
} from "./review-controls";
import {
  inbox,
  mediaFixtures,
  outbox,
  receipts,
  reviewConfirmations,
} from "./schema";

type Inbound = typeof inbox.$inferSelect;
const earlierReview = alias(inbox, "earlier_review");
export const reviewKinds = sql`('invoice_review','review_choice','review_action','invoice_command','customer_status')`;
const earlierInScope = and(
  eq(earlierReview.workspaceId, inbox.workspaceId),
  eq(earlierReview.recipientId, inbox.recipientId),
  sql`${earlierReview.kind} in ${reviewKinds}`,
  sql`(${earlierReview.createdAt}, ${earlierReview.id}) < (${inbox.createdAt}, ${inbox.id})`,
);

export function earlierQueuedReview(tx: WorkerTx) {
  return tx
    .select({ id: earlierReview.id })
    .from(earlierReview)
    .where(and(earlierInScope, eq(earlierReview.state, "queued")));
}

export async function queueFixtureReply(
  tx: WorkerTx,
  event: Inbound,
  reply: Pick<
    typeof inbox.$inferInsert,
    | "replyText"
    | "replyButtons"
    | "invoiceReview"
    | "reviewExpiresAt"
    | "promptForReviewId"
  >,
) {
  await tx.update(inbox).set(reply).where(eq(inbox.id, event.id));
  await enqueueReply(tx, {
    workspaceId: event.workspaceId,
    recipientId: event.recipientId,
    key: event.id,
  });
}

async function writeReview(
  tx: WorkerTx,
  event: Inbound,
  draft: OfflineInvoiceReview,
  control: { phone: string; expiresAt: Date; secret?: string },
  message?: string,
) {
  const rendered = message
    ? { replyText: message, replyButtons: [] }
    : renderFixtureReview({
        id: event.id,
        workspaceId: event.workspaceId,
        draft,
        ...control,
      });
  await queueFixtureReply(tx, event, {
    ...rendered,
    invoiceReview: draft,
    reviewExpiresAt: control.expiresAt,
  });
  return null;
}

export async function reviewFixtureInvoice(
  tx: WorkerTx,
  event: Inbound,
  secret?: string,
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
  let draft: OfflineInvoiceReview;
  try {
    const extracted = await extractInvoiceOffline({
      bytes: media.bytes,
      mimeType: media.mimeType,
      deadlineAt: Date.now() + 18_000,
    });
    draft = offlineReviewDraft(preservePrintedMoney(extracted), event.id, {
      exactMoney: true,
    });
    const fingerprint = fixtureFileFingerprint(media.mimeType, media.bytes);
    if (fingerprint)
      draft.fixtureDocument = {
        ...fingerprint,
        mediaId: media.mediaId,
        mimeType: media.mimeType,
        originalFileName: media.originalFileName,
      };
  } catch {
    return "OFFLINE_REVIEW_UNAVAILABLE";
  }
  const authority = await fixtureAuthority(tx, event, "customer_service");
  if (authority.error) return authority.error;
  const phone = authority.recipient.fixturePhone;
  if (authority.audience !== "owner" || !phone) return "BINDING_UNVERIFIED";
  return writeReview(tx, event, draft, {
    phone,
    secret,
    expiresAt: new Date(event.createdAt.getTime() + reviewLifetimeMs),
  });
}

async function currentReview(tx: WorkerTx, event: Inbound) {
  const [previous] = await tx
    .select({
      id: earlierReview.id,
      draft: earlierReview.invoiceReview,
      expiresAt: earlierReview.reviewExpiresAt,
      replyText: earlierReview.replyText,
      buttons: earlierReview.replyButtons,
    })
    .from(earlierReview)
    .innerJoin(inbox, eq(inbox.id, event.id))
    .where(
      and(
        earlierInScope,
        // A new photo supersedes the old one even if extraction failed.
        or(
          eq(earlierReview.kind, "invoice_review"),
          isNotNull(earlierReview.invoiceReview),
        ),
      ),
    )
    .orderBy(desc(earlierReview.createdAt), desc(earlierReview.id))
    .limit(1);
  return previous;
}

async function acceptedReference(
  tx: WorkerTx,
  event: Inbound,
  reviewId: string,
  options?: {
    contextId: string;
    allowEditPrompt: boolean;
  },
) {
  const context = options?.contextId.match(
    /^fixture-wamid\.([0-9a-f-]{36})$/i,
  )?.[1];
  if (
    options &&
    (!context ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(context))
  )
    return null;
  const [accepted] = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .innerJoin(receipts, eq(receipts.outboxId, outbox.id))
    .innerJoin(
      inbox,
      and(
        eq(inbox.workspaceId, outbox.workspaceId),
        eq(inbox.recipientId, outbox.recipientId),
        eq(inbox.id, outbox.key),
      ),
    )
    .where(
      and(
        eq(outbox.workspaceId, event.workspaceId),
        eq(outbox.recipientId, event.recipientId),
        eq(outbox.state, "sent"),
        eq(outbox.kind, "reply"),
        context ? eq(outbox.id, context) : undefined,
        options?.allowEditPrompt
          ? or(eq(inbox.id, reviewId), eq(inbox.promptForReviewId, reviewId))
          : eq(inbox.id, reviewId),
      ),
    );
  return accepted?.id ?? null;
}

export async function applyFixtureReview(
  tx: WorkerTx,
  event: Inbound,
  secret: string | undefined,
  effects: ReturnType<typeof fixtureSaveOptions>,
) {
  const authority = await fixtureAuthority(tx, event, "customer_service");
  if (authority.error) return authority.error;
  const phone = authority.recipient.fixturePhone;
  if (authority.audience !== "owner" || !phone) return "BINDING_UNVERIFIED";
  const previous = await currentReview(tx, event);
  const draft = previous?.draft;
  if (!draft) return "FIXTURE_REVIEW_UNAVAILABLE";
  if (draft.stage === "saved" || draft.stage === "canceled")
    return "FIXTURE_REVIEW_CLOSED";
  const expiresAt = previous.expiresAt;
  if (!expiresAt || expiresAt.getTime() <= Date.now())
    return "FIXTURE_REVIEW_EXPIRED";
  const control = { phone, expiresAt, secret };
  const saveOwnerId = effects.save ? authority.recipient.ownerId : null;
  const input = event.actionInput;
  if (input?.kind === "customer_status") return "BINDING_UNVERIFIED";

  let choice = event.reviewChoice;
  if (input?.kind === "button") {
    const decision = fixtureButtonDecision(
      {
        id: previous.id,
        workspaceId: event.workspaceId,
        draft,
        ...control,
      },
      input.id,
    );
    if (
      !decision ||
      !previous.buttons?.some((button) => button.id === input.id) ||
      !(await acceptedReference(
        tx,
        event,
        previous.id,
        input.contextId
          ? {
              contextId: input.contextId,
              allowEditPrompt: false,
            }
          : undefined,
      ))
    )
      return "FIXTURE_REVIEW_CHOICE_INVALID";

    if (
      decision === "edit_customer" ||
      decision === "edit_date" ||
      decision === "edit_amount"
    ) {
      await queueFixtureReply(tx, event, {
        replyText: OFFLINE_EDIT_PROMPTS[decision],
        promptForReviewId: previous.id,
      });
      return null;
    }
    if (decision === "confirm")
      return confirmFixtureReview(
        tx,
        event,
        previous,
        draft,
        control,
        saveOwnerId,
        effects,
      );
    choice =
      decision === "issued_by_me"
        ? "issued"
        : decision === "received_from_supplier"
          ? "supplier"
          : "cancel";
  }

  if (input?.kind === "confirm") {
    if (
      !input.contextId ||
      !(await acceptedReference(tx, event, previous.id, {
        contextId: input.contextId,
        allowEditPrompt: false,
      }))
    )
      return "FIXTURE_REVIEW_CONTEXT_REQUIRED";
    return confirmFixtureReview(
      tx,
      event,
      previous,
      draft,
      control,
      saveOwnerId,
      effects,
    );
  }
  if (input?.kind === "correction") {
    if (
      input.contextId &&
      !(await acceptedReference(tx, event, previous.id, {
        contextId: input.contextId,
        allowEditPrompt: true,
      }))
    )
      return "FIXTURE_REVIEW_CONTEXT_REQUIRED";
    const corrected = correctOfflineReview(draft, input.text, {
      parseCorrection: parseFixtureCorrection,
      messageId: event.id,
    });
    if (!corrected) {
      await queueFixtureReply(tx, event, {
        replyText:
          "Use a full date in YYYY-MM-DD or enter the exact amount and currency, such as “set total to 100.25 INR”. Nothing was changed.",
      });
      return "FIXTURE_CORRECTION_INVALID";
    }
    return writeReview(tx, event, corrected, control);
  }

  if (choice === "issued") {
    const next =
      correctOfflineReview(draft, "Issued by me", {
        parseCorrection: () => null,
        messageId: event.id,
      }) ?? draft;
    return writeReview(tx, event, next, control);
  }
  if (choice === "supplier" || choice === "cancel") {
    return writeReview(
      tx,
      event,
      { ...draft, stage: "canceled" },
      control,
      choice === "supplier"
        ? OFFLINE_SUPPLIER_REPLY
        : "Invoice review canceled. Nothing was saved.",
    );
  }
  return "FIXTURE_REVIEW_CHOICE_INVALID";
}

async function confirmFixtureReview(
  tx: WorkerTx,
  event: Inbound,
  previous: { id: string; replyText: string | null },
  draft: OfflineInvoiceReview,
  control: { phone: string; expiresAt: Date; secret?: string },
  saveOwnerId: string | null,
  effects: ReturnType<typeof fixtureSaveOptions>,
) {
  if (
    draft.stage !== "proposal" ||
    resolveOfflineReview(draft).stage !== "proposal" ||
    !visibleFixtureReview(draft, previous.replyText)
  )
    return "FIXTURE_REVIEW_INCOMPLETE";
  if (saveOwnerId) {
    try {
      await assertFixtureDelivery(tx);
    } catch (error) {
      if (
        !(error instanceof FixtureDeliveryUnavailable) ||
        error.code !== "DELIVERY_PAUSED"
      )
        throw error;
      return "FIXTURE_SAVE_PAUSED";
    }
  }
  const saved = saveOwnerId
    ? await saveFixtureInvoice(
        tx,
        {
          workspaceId: event.workspaceId,
          recipientId: event.recipientId,
          ownerId: saveOwnerId,
          reviewId: previous.id,
          phone: control.phone,
        },
        draft,
        effects,
      )
    : null;
  if (saved?.error) return saved.error;
  await tx.insert(reviewConfirmations).values({
    workspaceId: event.workspaceId,
    recipientId: event.recipientId,
    sourceId: draft.sourceMessageId,
    approvedReviewId: previous.id,
    confirmationEventId: event.id,
    invoice: draft.invoice,
    savedInvoiceId: saved?.invoiceId,
    evidence: saved
      ? {
          fixtureDocument: draft.fixtureDocument,
          printedEvidence: draft.printedEvidence,
          ownerProvidedFacts: draft.ownerProvidedFacts,
        }
      : undefined,
  });
  return writeReview(
    tx,
    event,
    { ...draft, stage: "saved" },
    control,
    saved
      ? effects.privateBucket
        ? "Invoice draft saved in the test workspace. The original file is awaiting verification."
        : "Invoice saved in the test workspace."
      : "Invoice confirmation recorded in the test ledger.",
  );
}
