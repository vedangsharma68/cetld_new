import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import type { WorkerDb, WorkerTx } from "./db";
import { assertFixtureDelivery } from "./delivery-control";
import {
  admitFixtureFrame,
  fixtureServiceReply,
  frameDigest,
  type ReplyScope,
} from "./delivery-frame";
import { outbox, receipts } from "./schema";
import { fixtureAuthority } from "./recipient-scope";
import { fixtureCustomerStatus } from "./customer-status";
import { invoiceTurnStillCurrent } from "./invoice-context";
import { checkReminderForDispatch, finishReminder } from "./reminders";

const clock = sql`clock_timestamp()`;
const maxAttempts = 5;
const due = and(eq(outbox.state, "queued"), lte(outbox.availableAt, clock));
const expired = and(eq(outbox.state, "handoff"), lte(outbox.leaseUntil, clock));
export type TransportCode =
  "FAKE_TEMPORARY" | "FAKE_REJECTED" | "FAKE_ACK_LOST";
export class TransportError extends Error {
  constructor(readonly code: TransportCode) {
    super(code);
  }
}

export function deliveryFailure(
  code: Exclude<TransportCode, "FAKE_ACK_LOST"> | "SNAPSHOT_UNAVAILABLE",
  attempts: number,
) {
  const retry = code !== "FAKE_REJECTED" && attempts < maxAttempts;
  return {
    state: retry ? ("queued" as const) : ("failed" as const),
    retrySeconds: retry ? 30 * 2 ** (attempts - 1) : 0,
  };
}

export async function enqueueReply(tx: WorkerTx, input: ReplyScope) {
  const intent = await fixtureServiceReply(tx, input);
  if (!intent) throw new Error("OUTBOUND_INTENT_INVALID");
  const [inserted] = await tx
    .insert(outbox)
    .values({
      ...input,
      kind: "reply",
      frame: intent.frame,
    })
    .onConflictDoNothing({
      target: [outbox.workspaceId, outbox.kind, outbox.key],
    })
    .returning({ id: outbox.id });
  if (inserted) return inserted.id;
  const [existing] = await tx
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.workspaceId, input.workspaceId),
        eq(outbox.kind, "reply"),
        eq(outbox.key, input.key),
      ),
    );
  if (
    !existing ||
    existing.recipientId !== input.recipientId ||
    existing.frame !== intent.frame
  )
    throw new Error("OUTBOUND_IDEMPOTENCY_CONFLICT");
  return existing.id;
}

type FakeTransport = (
  tx: WorkerTx,
  outboxId: string,
  frame: string,
) => Promise<void>;

export async function recordFakeReceipt(
  tx: WorkerTx,
  outboxId: string,
  frame?: string,
) {
  const [job] = await tx
    .select({ frame: outbox.frame })
    .from(outbox)
    .where(and(eq(outbox.id, outboxId), eq(outbox.state, "handoff")));
  const accepted = frame ?? job?.frame;
  if (!accepted || accepted !== job?.frame)
    throw new Error("FAKE_FRAME_CHANGED");
  await tx
    .insert(receipts)
    .values({ outboxId, frameDigest: frameDigest(accepted) });
}

type Handoff = { id: string; token: string };
const clearLease = { leaseToken: null, leaseUntil: null } as const;

export async function reserveFixtureHandoff(
  db: WorkerDb,
): Promise<Handoff | undefined> {
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
    const [job] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(due)
      .orderBy(asc(outbox.availableAt), asc(outbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return;
    const token = randomUUID();
    await tx
      .update(outbox)
      .set({
        state: "handoff",
        leaseToken: token,
        leaseUntil: sql`clock_timestamp() + interval '30 seconds'`,
      })
      .where(eq(outbox.id, job.id));
    return { id: job.id, token };
  });
}

export async function quarantineExpiredHandoff(db: WorkerDb) {
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx, true);
    const [job] = await tx
      .select()
      .from(outbox)
      .where(expired)
      .orderBy(asc(outbox.leaseUntil), asc(outbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return "idle";
    await tx
      .update(outbox)
      .set({
        ...clearLease,
        state: "quarantined",
        attempts: job.attempts + 1,
        errorCode: "HANDOFF_EXPIRED",
        finishedAt: clock,
      })
      .where(eq(outbox.id, job.id));
    if (job.reminderId)
      await finishReminder(
        tx,
        job.reminderId,
        "quarantined",
        "HANDOFF_EXPIRED",
      );
    return "quarantined";
  });
}

type Job = typeof outbox.$inferSelect;
type FinalState = "sent" | "blocked" | "failed" | "quarantined";

async function authorizeFrame(tx: WorkerTx, job: Job) {
  if (job.reminderId) {
    const error = await checkReminderForDispatch(tx, job);
    if (error) return { error };
  }
  const authority = await fixtureAuthority(
    tx,
    job,
    job.kind === "reminder" ? "invoice_updates" : "customer_service",
  );
  if (authority.error) return { error: authority.error };
  const phone = authority.recipient.fixturePhone;
  if (!phone || !job.frame) return { error: "OUTBOUND_INTENT_INVALID" };
  if (job.kind === "reply") {
    const reply = await fixtureServiceReply(tx, job);
    if (!reply) return { error: "OUTBOUND_INTENT_INVALID" };
    if (!reply.inWindow) return { error: "SERVICE_WINDOW_CLOSED" };
    if (reply.frame !== job.frame) return { error: "OUTBOUND_INTENT_CHANGED" };
    if (
      (reply.input?.kind === "invoice_command" ||
        reply.input?.kind === "reminder_reply") &&
      !(await invoiceTurnStillCurrent(
        tx,
        job,
        authority.recipient,
        reply.body!,
      ))
    )
      return { error: "INVOICE_CONTEXT_CHANGED" };
    if (reply.input?.kind === "customer_status") {
      const customerId = authority.recipient.customerId;
      if (
        !customerId ||
        (await fixtureCustomerStatus(
          tx,
          job.workspaceId,
          customerId,
          reply.input.invoiceNumber,
        )) !== reply.body
      )
        return { error: "CUSTOMER_INVOICE_CHANGED" };
    }
  }
  return {
    error: null,
    phone,
    audience: authority.audience,
    frame: job.frame,
  } as const;
}

export async function dispatchOne(
  db: WorkerDb,
  sendFake: FakeTransport = recordFakeReceipt,
) {
  const claim = await reserveFixtureHandoff(db);
  if (!claim) return "idle";
  return dispatchFixtureHandoff(db, claim, sendFake);
}

export async function dispatchFixtureHandoff(
  db: WorkerDb,
  claim: Handoff,
  sendFake: FakeTransport = recordFakeReceipt,
) {
  const result = await db.transaction(async (tx) => {
    await assertFixtureDelivery(tx);
    const [job] = await tx
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.id, claim.id),
          eq(outbox.state, "handoff"),
          eq(outbox.leaseToken, claim.token),
          gt(outbox.leaseUntil, clock),
        ),
      )
      .for("update");
    if (!job) return "idle" as const;
    const attempts = job.attempts + 1;
    const finish = async (
      state: FinalState,
      errorCode: string | null = null,
    ) => {
      await tx
        .update(outbox)
        .set({ ...clearLease, state, attempts, errorCode, finishedAt: clock })
        .where(eq(outbox.id, job.id));
      if (job.reminderId)
        await finishReminder(tx, job.reminderId, state, errorCode);
      return state;
    };
    const retry = async (
      code: Exclude<TransportCode, "FAKE_ACK_LOST"> | "SNAPSHOT_UNAVAILABLE",
    ) => {
      const failure = deliveryFailure(code, attempts);
      if (failure.state === "failed") return finish("failed", code);
      await tx
        .update(outbox)
        .set({
          ...clearLease,
          state: "queued",
          attempts,
          errorCode: code,
          availableAt: sql`clock_timestamp() + ${failure.retrySeconds} * interval '1 second'`,
        })
        .where(eq(outbox.id, job.id));
      return "retry" as const;
    };

    const admitted = await authorizeFrame(tx, job);
    if (admitted.error !== null) return finish("blocked", admitted.error);
    try {
      await admitFixtureFrame(
        tx,
        job,
        admitted.phone,
        admitted.frame,
        admitted.audience,
      );
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "PRIVATE_PAYLOAD_BLOCKED"
      )
        throw error;
      if ("retryable" in error && error.retryable)
        return retry("SNAPSHOT_UNAVAILABLE");
      return finish("blocked", "PRIVATE_PAYLOAD_BLOCKED");
    }
    if (job.kind === "reply" && !(await fixtureServiceReply(tx, job))?.inWindow)
      return finish("blocked", "SERVICE_WINDOW_CLOSED");
    const [activeLease] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(and(eq(outbox.id, job.id), gt(outbox.leaseUntil, clock)));
    if (!activeLease) return finish("quarantined", "HANDOFF_EXPIRED");
    try {
      const uncertain = await tx.transaction(async (attempt) => {
        try {
          await sendFake(attempt, job.id, admitted.frame);
          return false;
        } catch (error) {
          // In this one scenario the simulated provider may have accepted
          // the frame. Keep that evidence, but never treat it as an ACK.
          if (error instanceof TransportError && error.code === "FAKE_ACK_LOST")
            return true;
          throw error;
        }
      });
      return uncertain
        ? finish("quarantined", "FAKE_ACK_LOST")
        : finish("sent");
    } catch (error) {
      if (error instanceof TransportError && error.code !== "FAKE_ACK_LOST")
        return retry(error.code);
      // The savepoint rolled back the entire in-DB fake effect. A crash or
      // lost database connection cannot run this release and stays fenced.
      await tx
        .update(outbox)
        .set({ ...clearLease, state: "queued" })
        .where(eq(outbox.id, job.id));
      return { interruption: error };
    }
  });
  if (typeof result !== "string") throw result.interruption;
  return result;
}

export async function previewDispatch(db: WorkerDb, limit: number) {
  const candidates = await db
    .select({ id: outbox.id })
    .from(outbox)
    .where(due)
    .orderBy(asc(outbox.availableAt), asc(outbox.id))
    .limit(limit);
  return { candidates: candidates.length, mode: "dry-run" as const };
}
