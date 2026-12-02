import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { WorkerDb, WorkerTx } from "./db";
import { outbox, receipts, recipients } from "./schema";
import { checkReminderForDispatch, finishReminder } from "./reminders";

const clock = sql`clock_timestamp()`;
const maxAttempts = 5;
const due = and(eq(outbox.state, "queued"), lte(outbox.availableAt, clock));
export type TransportCode = "FAKE_TEMPORARY" | "FAKE_REJECTED";
export class TransportError extends Error {
  constructor(readonly code: TransportCode) {
    super(code);
  }
}

export function deliveryFailure(code: TransportCode, attempts: number) {
  const retry = code === "FAKE_TEMPORARY" && attempts < maxAttempts;
  return {
    state: retry ? ("queued" as const) : ("failed" as const),
    retrySeconds: retry ? 30 * 2 ** (attempts - 1) : 0,
  };
}

export async function enqueueReply(
  tx: WorkerTx,
  input: {
    workspaceId: string;
    recipientId: string;
    key: string;
  },
) {
  const [inserted] = await tx
    .insert(outbox)
    .values({ ...input, kind: "reply" })
    .onConflictDoNothing({
      target: [outbox.workspaceId, outbox.kind, outbox.key],
    })
    .returning({ id: outbox.id });
  if (inserted) return inserted.id;
  const [existing] = await tx
    .select({ id: outbox.id, recipientId: outbox.recipientId })
    .from(outbox)
    .where(
      and(
        eq(outbox.workspaceId, input.workspaceId),
        eq(outbox.kind, "reply"),
        eq(outbox.key, input.key),
      ),
    );
  if (!existing || existing.recipientId !== input.recipientId)
    throw new Error("OUTBOUND_IDEMPOTENCY_CONFLICT");
  return existing.id;
}

type FakeTransport = (tx: WorkerTx, outboxId: string) => Promise<void>;

export const recordFakeReceipt: FakeTransport = async (tx, outboxId) => {
  // This ledger insert is the entire fake delivery, in the same database
  // transaction as claim, authorization and queue completion.
  await tx.insert(receipts).values({ outboxId }).onConflictDoNothing();
};

export async function dispatchOne(
  db: WorkerDb,
  sendFake: FakeTransport = recordFakeReceipt,
) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(outbox)
      .where(due)
      .orderBy(asc(outbox.availableAt), asc(outbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return "idle";

    const attempts = job.attempts + 1;
    const finish = async (
      state: "sent" | "blocked" | "failed",
      errorCode: string | null = null,
    ) => {
      await tx
        .update(outbox)
        .set({ state, errorCode, attempts, finishedAt: clock })
        .where(eq(outbox.id, job.id));
      if (job.reminderId)
        await finishReminder(tx, job.reminderId, state, errorCode);
      return state;
    };
    const reminderError = job.reminderId
      ? await checkReminderForDispatch(tx, job)
      : null;
    if (reminderError) return finish("blocked", reminderError);

    const [recipient] = await tx
      .select({
        consented: sql<boolean>`${recipients.consentedAt} <= clock_timestamp()`,
        revokedAt: recipients.revokedAt,
      })
      .from(recipients)
      .where(
        and(
          eq(recipients.workspaceId, job.workspaceId),
          eq(recipients.id, job.recipientId),
        ),
      )
      .for("share");
    if (recipient?.revokedAt) return finish("blocked", "CONSENT_REVOKED");
    if (!recipient?.consented) return finish("blocked", "CONSENT_UNVERIFIED");

    try {
      // Roll back the fake effect before recording any typed failure.
      await tx.transaction((attempt) => sendFake(attempt, job.id));
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
      const failure = deliveryFailure(error.code, attempts);
      if (failure.state === "failed") return finish("failed", error.code);
      await tx
        .update(outbox)
        .set({
          attempts,
          errorCode: error.code,
          availableAt: sql`clock_timestamp() + ${failure.retrySeconds} * interval '1 second'`,
        })
        .where(eq(outbox.id, job.id));
      return "retry";
    }
    return finish("sent");
  });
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
