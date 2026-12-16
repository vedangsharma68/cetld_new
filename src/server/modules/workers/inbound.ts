import "server-only";
import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, isNull, notExists, or, sql } from "drizzle-orm";
import { fixtureCustomerStatus } from "./customer-status";
import {
  assertFixtureDelivery,
  FixtureDeliveryUnavailable,
} from "./delivery-control";
import { observeFixtureDelivery } from "./delivery-status";
import type { WorkerDb, WorkerTx } from "./db";
import type { fixtureSaveOptions } from "./config";
import { fixtureAuthority } from "./recipient-scope";
import { applyInvoiceCommand } from "./invoice-actions";
import {
  applyFixtureReview,
  earlierQueuedReview,
  queueFixtureReply,
  reviewFixtureInvoice,
  reviewKinds,
} from "./review-worker";
import {
  inbox,
  type DeliveryStatus,
  recipients,
  type FixtureAction,
} from "./schema";

const clock = sql`clock_timestamp()`;

type Event = Pick<
  typeof inbox.$inferInsert,
  "workspaceId" | "recipientId" | "key" | "callbackDigest" | "providerTimestamp"
> & { actionInput?: FixtureAction; deliveryStatus?: DeliveryStatus } & (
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
        kind: "review_action" | "customer_status" | "invoice_command";
        actionInput: FixtureAction;
        outboxId?: never;
        mediaId?: never;
        mediaType?: never;
        reviewChoice?: never;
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
    existing.reviewChoice !== (event.reviewChoice ?? null) ||
    existing.deliveryStatus !== (event.deliveryStatus ?? null) ||
    !isDeepStrictEqual(
      existing.providerTimestamp,
      event.providerTimestamp ?? null,
    ) ||
    !isDeepStrictEqual(existing.actionInput, event.actionInput ?? null)
  )
    throw new Error("INBOUND_IDEMPOTENCY_CONFLICT");
  return existing.id;
}

async function processCustomerStatus(
  tx: WorkerTx,
  event: typeof inbox.$inferSelect,
) {
  const authority = await fixtureAuthority(tx, event, "customer_service");
  if (authority.error) return authority.error;
  const customerId = authority.recipient.customerId;
  if (
    authority.audience !== "customer" ||
    !customerId ||
    event.actionInput?.kind !== "customer_status"
  )
    return "BINDING_UNVERIFIED";
  const replyText = await fixtureCustomerStatus(
    tx,
    event.workspaceId,
    customerId,
    event.actionInput.invoiceNumber,
  );
  await queueFixtureReply(tx, event, { replyText });
  return null;
}

export async function processInboundOne(
  db: WorkerDb,
  reviewSecret: string | undefined,
  effects: ReturnType<typeof fixtureSaveOptions>,
  invoiceActions: boolean,
) {
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx, true);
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
            notExists(earlierQueuedReview(tx)),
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
        if (!(await observeFixtureDelivery(tx, event)))
          errorCode = "UNPROVEN_RECEIPT";
        break;
      case "unsupported":
        errorCode = "UNSUPPORTED_EVENT";
        break;
      case "invoice_review":
        errorCode = await reviewFixtureInvoice(tx, event, reviewSecret);
        break;
      case "review_choice":
      case "review_action":
        errorCode = await applyFixtureReview(tx, event, reviewSecret, effects);
        break;
      case "customer_status":
        errorCode = await processCustomerStatus(tx, event);
        break;
      case "invoice_command":
        if (!invoiceActions) {
          errorCode = "INVOICE_ACTIONS_DISABLED";
          break;
        }
        try {
          await assertFixtureDelivery(tx);
          errorCode = await applyInvoiceCommand(tx, event, effects.accounting);
        } catch (error) {
          if (
            !(error instanceof FixtureDeliveryUnavailable) ||
            error.code !== "DELIVERY_PAUSED"
          )
            throw error;
          errorCode = "INVOICE_ACTIONS_PAUSED";
        }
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
