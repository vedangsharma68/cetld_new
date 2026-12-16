import "server-only";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
} from "@/server/db/schema";
import type { db } from "@/server/db/client";
import type { HostedWorkerConfig } from "./config";
import { hostedClock, hostedLanes, hostedWorkerControl } from "./control";
import {
  applyHostedDeliveryStatus,
  authorizedHostedService,
  stageHostedStatusReply,
} from "./delivery";
import { HostedMediaFailure, isHostedMedia, readHostedMedia } from "./media";
import {
  hostedMediaPredicate,
  newerHostedMedia,
  stageHostedOwnerReview,
} from "./owner-review";
import {
  hostedReminderResponse,
  hostedReminderResponsePredicate,
  recordHostedReminderResponse,
  stageOneHostedReminder,
} from "./reminders";
import { lockWhatsAppPhone, type HostedTx } from "./scope";

type Database = Pick<typeof db, "transaction">;
type Event = typeof whatsappEvents.$inferSelect;
const earlier = alias(whatsappEvents, "earlier_event");
const leaseMs = 40_000;
const maxAttempts = 4;
const mediaPausePollMs = 250;
const due = () => sql`clock_timestamp()`;
class HostedMediaPaused extends Error {}

async function recover(tx: HostedTx) {
  const expired = await tx
    .select({ id: whatsappEvents.id, attempts: whatsappEvents.attempts })
    .from(whatsappEvents)
    .where(
      and(
        eq(whatsappEvents.state, "processing"),
        lte(whatsappEvents.leaseUntil, due()),
      ),
    )
    .orderBy(asc(whatsappEvents.leaseUntil))
    .limit(20)
    .for("update", { skipLocked: true });
  for (const event of expired) {
    const exhausted = event.attempts >= maxAttempts;
    await tx
      .update(whatsappEvents)
      .set({
        state: exhausted ? "held" : "pending",
        leaseToken: null,
        leaseUntil: null,
        availableAt: due(),
        resultCode: exhausted ? "LEASE_ATTEMPTS_EXHAUSTED" : "LEASE_RECOVERED",
      })
      .where(eq(whatsappEvents.id, event.id));
  }
  const handoffs = await tx
    .select({ id: whatsappDeliveries.id })
    .from(whatsappDeliveries)
    .where(
      and(
        eq(whatsappDeliveries.state, "handoff"),
        or(
          isNull(whatsappDeliveries.leaseUntil),
          lte(whatsappDeliveries.leaseUntil, due()),
        ),
      ),
    )
    .limit(20)
    .for("update", { skipLocked: true });
  if (handoffs.length)
    await tx
      .update(whatsappDeliveries)
      .set({ state: "ambiguous", leaseUntil: null })
      .where(
        inArray(
          whatsappDeliveries.id,
          handoffs.map(({ id }) => id),
        ),
      );
  return { inboundRecovered: expired.length, quarantined: handoffs.length };
}

async function accountFor(tx: HostedTx, event: Event) {
  const [account] = await tx
    .select()
    .from(whatsappAccounts)
    .where(
      and(
        eq(whatsappAccounts.id, event.accountId),
        eq(whatsappAccounts.workspaceId, event.workspaceId),
      ),
    )
    .for("share");
  return account;
}

async function claim(
  tx: HostedTx,
  config: HostedWorkerConfig,
  skip: string[],
  allowMedia: boolean,
) {
  const lanes = hostedLanes(config, await hostedWorkerControl(tx));
  if (!lanes.worker) return null;
  const statusCorrelation = exists(
    tx
      .select({ id: whatsappDeliveries.id })
      .from(whatsappDeliveries)
      .innerJoin(
        whatsappRecipients,
        eq(whatsappDeliveries.recipientId, whatsappRecipients.id),
      )
      .where(
        and(
          eq(whatsappDeliveries.accountId, whatsappEvents.accountId),
          eq(whatsappDeliveries.workspaceId, whatsappEvents.workspaceId),
          eq(whatsappDeliveries.providerMessageId, whatsappEvents.providerId),
          isNotNull(whatsappDeliveries.acceptedAt),
          eq(whatsappRecipients.phone, whatsappEvents.phone),
        ),
      ),
  );
  const owner = exists(
    tx
      .select({ id: whatsappRecipients.id })
      .from(whatsappRecipients)
      .where(
        and(
          eq(whatsappRecipients.id, whatsappEvents.recipientId),
          eq(whatsappRecipients.accountId, whatsappEvents.accountId),
          eq(whatsappRecipients.workspaceId, whatsappEvents.workspaceId),
          isNotNull(whatsappRecipients.ownerId),
        ),
      ),
  );
  const earlierTurn = exists(
    tx
      .select({ id: earlier.id })
      .from(earlier)
      .where(
        and(
          eq(earlier.accountId, whatsappEvents.accountId),
          eq(earlier.recipientId, whatsappEvents.recipientId),
          eq(earlier.kind, "message"),
          inArray(earlier.state, ["pending", "processing"]),
          sql`(${earlier.receivedAt},${earlier.id}) < (${whatsappEvents.receivedAt},${whatsappEvents.id})`,
        ),
      ),
  );
  const mediaInput =
    lanes.media && allowMedia
      ? and(owner, hostedMediaPredicate, isNull(whatsappEvents.ownerReview))
      : undefined;
  const ownerMediaReply = lanes.owner
    ? and(owner, hostedMediaPredicate, isNotNull(whatsappEvents.ownerReview))
    : undefined;
  const accountEnabled = exists(
    tx
      .select({ id: whatsappAccounts.id })
      .from(whatsappAccounts)
      .where(
        and(
          eq(whatsappAccounts.id, whatsappEvents.accountId),
          eq(whatsappAccounts.intakeEnabled, true),
        ),
      ),
  );
  const messageLanes = or(
    mediaInput,
    ownerMediaReply,
    lanes.owner
      ? and(owner, sql`not (${hostedMediaPredicate})`, sql`not ${earlierTurn}`)
      : undefined,
    lanes.reminders
      ? and(sql`not ${owner}`, hostedReminderResponsePredicate)
      : undefined,
    lanes.service
      ? and(
          sql`not ${owner}`,
          sql`not (${hostedMediaPredicate})`,
          sql`not (${hostedReminderResponsePredicate})`,
        )
      : undefined,
  );
  const workerQuery = tx
    .select()
    .from(whatsappEvents)
    .where(
      and(
        lt(whatsappEvents.attempts, maxAttempts),
        lte(whatsappEvents.availableAt, due()),
        skip.length
          ? sql`${whatsappEvents.id} not in (${sql.join(
              skip.map((id) => sql`${id}::uuid`),
              sql`,`,
            )})`
          : undefined,
        or(
          and(
            eq(whatsappEvents.kind, "status"),
            or(
              eq(whatsappEvents.state, "pending"),
              and(eq(whatsappEvents.state, "held"), statusCorrelation),
            ),
          ),
          and(
            eq(whatsappEvents.kind, "message"),
            eq(whatsappEvents.state, "pending"),
            accountEnabled,
            messageLanes ?? sql`false`,
          ),
        ),
      ),
    )
    .orderBy(asc(whatsappEvents.receivedAt), asc(whatsappEvents.id))
    .limit(1)
    .for("update", { skipLocked: true });
  const [event] = await workerQuery;
  if (!event) return null;
  const account = await accountFor(tx, event);
  if (!account) return null;
  const [lease] = await tx
    .update(whatsappEvents)
    .set({
      state: "processing",
      attempts: event.attempts + 1,
      leaseToken: randomUUID(),
      leaseUntil: new Date((await hostedClock(tx)).getTime() + leaseMs),
    })
    .where(eq(whatsappEvents.id, event.id))
    .returning();
  if (!lease) return null;
  const download = isHostedMedia(lease.payload) && !lease.ownerReview;
  if (download) {
    await lockWhatsAppPhone(tx, account.id, lease.phone);
    const recipient = await authorizedHostedService(tx, account, lease);
    if (!recipient?.ownerId || (await newerHostedMedia(tx, lease))) {
      await complete(tx, lease, "held", "MEDIA_AUTHORITY_UNAVAILABLE");
      return { lease, account, download: false, discarded: true } as const;
    }
  }
  return { lease, account, download, discarded: false } as const;
}

function leasedEvent(lease: Event) {
  return and(
    eq(whatsappEvents.id, lease.id),
    eq(whatsappEvents.state, "processing"),
    eq(whatsappEvents.leaseToken, lease.leaseToken!),
    gt(whatsappEvents.leaseUntil, due()),
  );
}

async function complete(
  tx: HostedTx,
  lease: Event,
  state: "applied" | "held" | "pending",
  resultCode: string,
  overrides: Partial<typeof whatsappEvents.$inferInsert> = {},
) {
  const [released] = await tx
    .update(whatsappEvents)
    .set({
      state,
      resultCode,
      leaseToken: null,
      leaseUntil: null,
      ...overrides,
    })
    .where(leasedEvent(lease))
    .returning({ id: whatsappEvents.id });
  return !!released;
}

function deferPausedLease(tx: HostedTx, lease: Event) {
  return complete(tx, lease, "pending", "LANE_PAUSED", {
    attempts: lease.attempts - 1,
  });
}

async function readMediaWhileEnabled(
  database: Database,
  config: HostedWorkerConfig,
  lease: Event,
  phoneNumberId: string,
  fetcher: typeof fetch,
) {
  if (!config.mediaAccess) return null;
  const cancellation = new AbortController();
  const finished = new AbortController();
  const check = async () => {
    cancellation.signal.throwIfAborted();
    const enabled = await database.transaction(
      async (tx) =>
        hostedLanes(config, await hostedWorkerControl(tx, false)).media,
    );
    if (!enabled) cancellation.abort(new HostedMediaPaused());
    cancellation.signal.throwIfAborted();
  };
  const monitor = (async () => {
    try {
      while (!finished.signal.aborted) {
        await delay(mediaPausePollMs, undefined, { signal: finished.signal });
        await check();
      }
    } catch (error) {
      if (!finished.signal.aborted) cancellation.abort(error);
    }
  })();
  try {
    return await readHostedMedia(
      lease,
      phoneNumberId,
      config.mediaAccess,
      fetcher,
      {
        signal: cancellation.signal,
        check,
      },
    );
  } catch (error) {
    cancellation.signal.throwIfAborted();
    throw error;
  } finally {
    finished.abort();
    await monitor;
  }
}

export async function runHostedWhatsAppTick(
  database: Database,
  config: HostedWorkerConfig,
  fetcher: typeof fetch = fetch,
) {
  const start = await database.transaction(async (tx) => {
    const lanes = hostedLanes(config, await hostedWorkerControl(tx));
    if (!lanes.worker) return { lanes, inboundRecovered: 0, quarantined: 0 };
    return { lanes, ...(await recover(tx)) };
  });
  const counts = {
    applied: 0,
    held: 0,
    deferred: 0,
    remindersQueued: 0,
    inboundRecovered: start.inboundRecovered,
    quarantined: start.quarantined,
  };
  if (!start.lanes.worker)
    return { ...counts, revisionOk: start.lanes.revisionOk, paused: true };

  const deadline = Date.now() + 45_000;
  const seen: string[] = [];
  let downloaded = false;
  for (let i = 0; i < 8 && Date.now() < deadline; i++) {
    const claimed = await database.transaction((tx) =>
      claim(tx, config, seen, !downloaded && deadline - Date.now() > 25_000),
    );
    if (!claimed) break;
    const { lease } = claimed;
    seen.push(lease.id);
    if (claimed.discarded) {
      counts.held++;
      continue;
    }
    try {
      if (claimed.download) downloaded = true;
      const media = claimed.download
        ? await readMediaWhileEnabled(
            database,
            config,
            lease,
            claimed.account.phoneNumberId,
            fetcher,
          )
        : null;
      const result = await database.transaction(async (tx) => {
        const lanes = hostedLanes(config, await hostedWorkerControl(tx));
        const [event] = await tx
          .select()
          .from(whatsappEvents)
          .where(leasedEvent(lease))
          .for("update");
        if (!event) return "deferred" as const;
        const account = await accountFor(tx, event);
        const defer = async () => {
          await deferPausedLease(tx, lease);
          return "deferred" as const;
        };
        if (!lanes.worker) return defer();
        const finish = async (applied: boolean, reason: string) => {
          if (
            !(await complete(tx, lease, applied ? "applied" : "held", reason))
          )
            throw new Error("Hosted inbound lease expired before commit");
          return applied ? ("applied" as const) : ("held" as const);
        };
        if (event.kind === "status")
          return finish(
            await applyHostedDeliveryStatus(tx, event),
            "DELIVERY_OBSERVED",
          );
        if (!account?.intakeEnabled || (claimed.download && !lanes.media))
          return defer();

        await lockWhatsAppPhone(tx, account.id, event.phone);
        const recipient = await authorizedHostedService(tx, account, event);
        if (!recipient) return finish(false, "RECIPIENT_UNAVAILABLE");
        if (isHostedMedia(event.payload)) {
          if (!recipient.ownerId || (await newerHostedMedia(tx, event)))
            return finish(false, "MEDIA_SUPERSEDED_OR_UNAUTHORIZED");
          const draft = media ?? event.ownerReview;
          if (!draft) return finish(false, "MEDIA_UNAVAILABLE");
          if (!lanes.owner) {
            if (!media) return defer();
            if (
              !(await complete(tx, lease, "pending", "OWNER_REPLY_PENDING", {
                attempts: 0,
                ownerReview: {
                  ...draft,
                  replyBody: "",
                  buttonIds: [],
                  confirmed: false,
                },
                reviewExpiresAt: new Date(event.receivedAt.valueOf() + 600_000),
              }))
            )
              throw new Error("Hosted inbound lease expired before commit");
            return "deferred" as const;
          }
          return finish(
            await stageHostedOwnerReview(
              tx,
              account,
              event,
              config.appSecret,
              draft,
            ),
            "OWNER_MEDIA_REVIEW",
          );
        }
        if (recipient.ownerId) {
          if (!lanes.owner) return defer();
          return finish(
            await stageHostedOwnerReview(tx, account, event, config.appSecret),
            "OWNER_REVIEW_TURN",
          );
        }
        if (hostedReminderResponse(event.payload)) {
          if (!lanes.reminders) return defer();
          const report = await recordHostedReminderResponse(tx, account, event);
          return finish(!!report, report ?? "REMINDER_RESPONSE_UNAVAILABLE");
        }
        if (!lanes.service) return defer();
        return finish(
          await stageHostedStatusReply(tx, account, event),
          "CUSTOMER_STATUS",
        );
      });
      counts[result]++;
    } catch (error) {
      const retryable =
        !(error instanceof HostedMediaFailure) || error.retryable;
      const retry = retryable && lease.attempts < maxAttempts;
      const result = await database.transaction(async (tx) => {
        if (claimed.download) {
          const lanes = hostedLanes(config, await hostedWorkerControl(tx));
          if (error instanceof HostedMediaPaused || !lanes.media) {
            await deferPausedLease(tx, lease);
            return "deferred";
          }
        }
        await complete(
          tx,
          lease,
          retry ? "pending" : "held",
          "WORKER_ATTEMPT_FAILED",
          {
            availableAt: new Date(
              (await hostedClock(tx)).valueOf() +
                5_000 * 2 ** (lease.attempts - 1),
            ),
          },
        );
        return retry ? "deferred" : "held";
      });
      counts[result]++;
    }
  }
  if (
    await database.transaction(
      async (tx) =>
        hostedLanes(config, await hostedWorkerControl(tx)).reminders &&
        (await stageOneHostedReminder(tx)),
    )
  )
    counts.remindersQueued++;
  return { ...counts, revisionOk: true, paused: false };
}

export async function readHostedWorkerHealth(
  database: Database,
  config: HostedWorkerConfig,
) {
  return database.transaction(async (tx) => {
    const control = await hostedWorkerControl(tx, false);
    const lanes = hostedLanes(config, control);
    const inbound = await tx
      .select({
        state: whatsappEvents.state,
        total: sql<number>`count(*)::int`,
      })
      .from(whatsappEvents)
      .groupBy(whatsappEvents.state);
    const deliveries = await tx
      .select({
        state: whatsappDeliveries.state,
        total: sql<number>`count(*)::int`,
      })
      .from(whatsappDeliveries)
      .groupBy(whatsappDeliveries.state);
    return {
      ...lanes,
      inbound,
      deliveries,
      intake: process.env.WHATSAPP_WEBHOOK_ENABLED === "true",
    };
  });
}
