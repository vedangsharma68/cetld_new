import "server-only";
import { count, inArray, sql } from "drizzle-orm";
import { invoiceLifecycleProposals as proposals } from "@/server/db/schema/invoice-lifecycle";
import { logger } from "@/server/lib/logger";
import { workerEnabled, type WorkerEnv, type WorkerName } from "./config";
import { openWorkerDatabase, type WorkerDb } from "./db";
import { dispatchOne, previewDispatch } from "./dispatch";
import { processInboundOne } from "./inbound";
import { scheduleOne } from "./reminders";
import { expirePending, pendingActionsDue } from "./expiry";
import { archiveTerminalPings, archivablePings } from "./retention";
import { inbox, outbox, reminders } from "./schema";

const batchSize = 20;
type Outcome =
  | "idle"
  | "done"
  | "review"
  | "queued"
  | "blocked"
  | "failed"
  | "retry"
  | "sent";

async function drain(processOne: () => Promise<Outcome>) {
  const outcomes: Partial<Record<Exclude<Outcome, "idle">, number>> = {};
  for (let i = 0; i < batchSize; i++) {
    const outcome = await processOne();
    if (outcome === "idle") break;
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  return outcomes;
}

async function withWorkerDb<T>(
  env: WorkerEnv,
  run: (db: WorkerDb) => Promise<T>,
) {
  const { db, close } = openWorkerDatabase(env);
  try {
    // The dedicated schema is provisioned separately from app migrations.
    // Fail before touching even a proposal if the fixture was never installed.
    await db.select({ id: inbox.id }).from(inbox).limit(0);
    return await run(db);
  } finally {
    await close();
  }
}

export async function runWorker(
  name: WorkerName,
  env: WorkerEnv,
  options: { fakeSend?: boolean } = {},
) {
  if (!workerEnabled(name, env)) return { status: "disabled" as const };
  try {
    const result = await withWorkerDb(env, async (db) => {
      switch (name) {
        case "outbound":
          return options.fakeSend
            ? {
                mode: "fake-send" as const,
                ...(await drain(() => dispatchOne(db))),
              }
            : previewDispatch(db, batchSize);
        case "inbound":
          return drain(() =>
            processInboundOne(db, env.NEWAPP_WHATSAPP_APP_SECRET),
          );
        case "reminders":
          return drain(() => scheduleOne(db));
        case "expiry":
          return { expired: await expirePending(db, batchSize) };
        case "retention":
          return { archived: await archiveTerminalPings(db, batchSize) };
      }
    });
    const needsReview =
      "failed" in result || "review" in result || "blocked" in result;
    logger[needsReview ? "warn" : "info"](
      { worker: name, ...result },
      "Test worker tick",
    );
    return { status: "ok" as const, ...result };
  } catch {
    logger.error(
      { worker: name, code: "WORKER_TICK_FAILED" },
      "Test worker tick failed",
    );
    throw new Error("WORKER_TICK_FAILED");
  }
}

async function healthCounts(db: WorkerDb, name: WorkerName) {
  const queued = { pending: count(), review: sql<number>`0`.mapWith(Number) };
  switch (name) {
    case "outbound": {
      const [row] = await db
        .select({
          pending: count(sql`case when ${outbox.state} = 'queued' then 1 end`),
          review: count(sql`case when ${outbox.state} = 'failed' then 1 end`),
        })
        .from(outbox)
        .where(inArray(outbox.state, ["queued", "failed"]));
      return row;
    }
    case "inbound": {
      const [row] = await db
        .select({
          pending: count(sql`case when ${inbox.state} = 'queued' then 1 end`),
          review: count(sql`case when ${inbox.state} = 'review' then 1 end`),
        })
        .from(inbox)
        .where(inArray(inbox.state, ["queued", "review"]));
      return row;
    }
    case "reminders": {
      const [row] = await db
        .select({
          pending: count(
            sql`case when ${reminders.state} in ('pending','queued') then 1 end`,
          ),
          review: count(
            sql`case when ${reminders.state} in ('failed','blocked') then 1 end`,
          ),
        })
        .from(reminders);
      return row;
    }
    case "expiry": {
      const [row] = await db
        .select(queued)
        .from(proposals)
        .where(pendingActionsDue);
      return row;
    }
    case "retention": {
      const [row] = await db.select(queued).from(inbox).where(archivablePings);
      return row;
    }
  }
}

export async function workerHealth(name: WorkerName, env: WorkerEnv) {
  if (!workerEnabled(name, env)) return { status: "disabled" as const };
  try {
    const counts = await withWorkerDb(env, (db) => healthCounts(db, name));
    return {
      ...counts,
      status: counts.review ? ("degraded" as const) : ("ok" as const),
    };
  } catch {
    logger.warn(
      { worker: name, code: "WORKER_HEALTH_UNAVAILABLE" },
      "Test worker health unavailable",
    );
    return { status: "unavailable" as const };
  }
}
