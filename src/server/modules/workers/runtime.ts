import "server-only";
import { and, count, eq, inArray, lte, sql } from "drizzle-orm";
import { invoiceLifecycleProposals as proposals } from "@/server/db/schema/invoice-lifecycle";
import { logger } from "@/server/lib/logger";
import {
  fixtureSaveOptions,
  fixtureInvoiceActionsEnabled,
  workerEnabled,
  type WorkerEnv,
  type WorkerName,
} from "./config";
import { openWorkerDatabase, type WorkerDb } from "./db";
import {
  dispatchOne,
  previewDispatch,
  quarantineExpiredHandoff,
} from "./dispatch";
import {
  assertFixtureDelivery,
  FixtureDeliveryUnavailable,
} from "./delivery-control";
import { processInboundOne } from "./inbound";
import { scheduleOne } from "./reminders";
import { expirePending, pendingActionsDue } from "./expiry";
import { archiveTerminalPings, archivablePings } from "./retention";
import { inbox, outbox, reminders } from "./schema";
import { loopbackPrivateInvoiceWriter } from "@/server/lib/private-invoice-original";
import {
  processInvoiceAccounting,
  processPrivateInvoiceOriginal,
} from "./invoice-effects";
import {
  protectedAccountingHandoff,
  type ProtectedAccounting,
} from "./protected-accounting";

const batchSize = 20;
type Outcome =
  | "idle"
  | "done"
  | "review"
  | "queued"
  | "blocked"
  | "failed"
  | "retry"
  | "quarantined"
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

async function runFakeOutbound(db: WorkerDb) {
  const recovered = await drain(() => quarantineExpiredHandoff(db));
  const delivery = await drain(() => dispatchOne(db));
  const quarantined =
    (recovered.quarantined ?? 0) + (delivery.quarantined ?? 0);
  return {
    mode: "fake-send" as const,
    ...delivery,
    ...(quarantined ? { quarantined } : {}),
  };
}

async function schedulerPreview(db: WorkerDb) {
  const clock = sql`clock_timestamp()`;
  return db.transaction(async (tx) => {
    await assertFixtureDelivery(tx, true);
    const [inbound] = await tx
      .select({ count: count() })
      .from(inbox)
      .where(eq(inbox.state, "queued"));
    const [scheduled] = await tx
      .select({ count: count() })
      .from(reminders)
      .where(
        and(eq(reminders.state, "pending"), lte(reminders.scheduledFor, clock)),
      );
    const [outbound] = await tx
      .select({ count: count() })
      .from(outbox)
      .where(and(eq(outbox.state, "queued"), lte(outbox.availableAt, clock)));
    return {
      mode: "dry-run" as const,
      inbound: inbound.count,
      reminders: scheduled.count,
      outbound: outbound.count,
    };
  });
}

const deliveryWorkers = ["inbound", "reminders", "outbound"] as const;
function enabled(name: WorkerName, env: WorkerEnv) {
  return (
    workerEnabled(name, env) &&
    (name !== "scheduler" ||
      deliveryWorkers.every((worker) => workerEnabled(worker, env)))
  );
}

export async function runWorker(
  name: WorkerName,
  env: WorkerEnv,
  options: {
    fakeSend?: boolean;
    accounting?: ProtectedAccounting;
  } = {},
) {
  if (!enabled(name, env)) return { status: "disabled" as const };
  try {
    const result = await withWorkerDb(env, async (db) => {
      const effects = fixtureSaveOptions(env);
      const inbound = () =>
        processInboundOne(
          db,
          env.NEWAPP_WHATSAPP_APP_SECRET,
          effects,
          fixtureInvoiceActionsEnabled(env),
        );
      switch (name) {
        case "outbound":
          return options.fakeSend
            ? runFakeOutbound(db)
            : previewDispatch(db, batchSize);
        case "scheduler": {
          if (!options.fakeSend) return schedulerPreview(db);
          await db.transaction((tx) => assertFixtureDelivery(tx));
          const inboundResult = await drain(inbound);
          const storageUrl = env.NEWAPP_WORKER_STORAGE_FIXTURE_URL;
          const write =
            effects.privateBucket && storageUrl
              ? await loopbackPrivateInvoiceWriter(storageUrl)
              : null;
          const handoff =
            effects.accounting && options.accounting
              ? protectedAccountingHandoff(options.accounting)
              : null;
          const privateFiles = write
            ? await drain(() => processPrivateInvoiceOriginal(db, write))
            : null;
          const accounting = handoff
            ? await drain(() =>
                processInvoiceAccounting(
                  db,
                  handoff,
                  effects.accountingBinding,
                ),
              )
            : null;
          return {
            mode: "fake-send" as const,
            inbound: inboundResult,
            ...(privateFiles ? { privateFiles } : {}),
            ...(accounting ? { accounting } : {}),
            reminders: await drain(() => scheduleOne(db)),
            outbound: await runFakeOutbound(db),
          };
        }
        case "inbound":
          return drain(inbound);
        case "reminders":
          return drain(() => scheduleOne(db));
        case "expiry":
          return { expired: await expirePending(db, batchSize) };
        case "retention":
          return { archived: await archiveTerminalPings(db, batchSize) };
      }
    });
    const needsReview =
      "failed" in result ||
      "review" in result ||
      "blocked" in result ||
      "quarantined" in result;
    logger[needsReview ? "warn" : "info"](
      { worker: name, ...result },
      "Test worker tick",
    );
    return { status: "ok" as const, ...result };
  } catch (error) {
    if (error instanceof FixtureDeliveryUnavailable)
      return {
        status:
          error.code === "DELIVERY_PAUSED"
            ? ("paused" as const)
            : ("unavailable" as const),
        reason: error.code,
      };
    logger.error(
      { worker: name, code: "WORKER_TICK_FAILED" },
      "Test worker tick failed",
    );
    throw new Error("WORKER_TICK_FAILED");
  }
}

async function healthCounts(
  db: WorkerDb,
  name: WorkerName,
): Promise<{ pending: number; review: number }> {
  const queued = { pending: count(), review: sql<number>`0`.mapWith(Number) };
  switch (name) {
    case "outbound": {
      const [row] = await db
        .select({
          pending: count(
            sql`case when ${outbox.state} in ('queued','handoff') then 1 end`,
          ),
          review: count(
            sql`case when ${outbox.state} in ('failed','quarantined') then 1 end`,
          ),
        })
        .from(outbox)
        .where(
          inArray(outbox.state, ["queued", "handoff", "failed", "quarantined"]),
        );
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
            sql`case when ${reminders.state} in ('failed','blocked','quarantined') then 1 end`,
          ),
        })
        .from(reminders);
      return row;
    }
    case "scheduler": {
      // Occurrences and transport jobs represent separate queue stages.
      const counts = await Promise.all(
        deliveryWorkers.map((worker) => healthCounts(db, worker)),
      );
      return {
        pending: counts.reduce((sum, row) => sum + row.pending, 0),
        review: counts.reduce((sum, row) => sum + row.review, 0),
      };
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
  if (!enabled(name, env)) return { status: "disabled" as const };
  try {
    const counts = await withWorkerDb(env, async (db) => {
      if (
        name === "scheduler" ||
        deliveryWorkers.some((worker) => worker === name)
      )
        await db.transaction((tx) => assertFixtureDelivery(tx, true));
      return healthCounts(db, name);
    });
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
