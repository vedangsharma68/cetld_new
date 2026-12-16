import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/server/db/client";
import {
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
} from "@/server/db/schema";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import { hostedClock, hostedLanes, hostedWorkerControl } from "./control";
import {
  authorizedHostedService,
  hostedFrameDigest,
  recordHostedDeliveryOutcome,
} from "./delivery";
import { lockWhatsAppPhone, type HostedTx } from "./scope";
import {
  sandboxPhoneNumberId,
  sandboxPing,
  sandboxReply,
  sandboxWabaId,
  type SandboxCanaryConfig,
} from "./sandbox-config";

const canaryCode = "SANDBOX_CANARY";
const acceptance = z.object({
  messaging_product: z.literal("whatsapp"),
  contacts: z.tuple([z.object({ wa_id: z.string() })]),
  messages: z.tuple([
    z.object({ id: z.string().regex(/^wamid\.[A-Za-z0-9_.=+/-]{1,250}$/) }),
  ]),
});

async function reserveCanary(tx: HostedTx, config: SandboxCanaryConfig) {
  const control = await hostedWorkerControl(tx);
  if (!hostedLanes(config.worker, control).worker || control?.servicePaused)
    return null;
  const [account] = await tx
    .select()
    .from(whatsappAccounts)
    .where(
      and(
        eq(whatsappAccounts.workspaceId, config.workspaceId),
        eq(whatsappAccounts.wabaId, sandboxWabaId),
        eq(whatsappAccounts.phoneNumberId, sandboxPhoneNumberId),
        eq(whatsappAccounts.intakeEnabled, true),
      ),
    )
    .for("share");
  if (!account) return null;
  await lockWhatsAppPhone(tx, account.id, config.recipient);
  const now = await hostedClock(tx);
  const [event] = await tx
    .select()
    .from(whatsappEvents)
    .where(
      and(
        eq(whatsappEvents.workspaceId, account.workspaceId),
        eq(whatsappEvents.accountId, account.id),
        eq(whatsappEvents.phone, config.recipient),
        eq(whatsappEvents.kind, "message"),
        eq(whatsappEvents.state, "pending"),
        sql`${whatsappEvents.payload}->>'message_type' = 'text'`,
        sql`${whatsappEvents.payload}->>'message_text' = ${sandboxPing}`,
        sql`${whatsappEvents.providerTimestamp} > ${new Date(now.valueOf() - 300_000).toISOString()}::timestamptz`,
        lte(whatsappEvents.receivedAt, now),
      ),
    )
    .orderBy(desc(whatsappEvents.receivedAt), desc(whatsappEvents.id))
    .limit(1)
    .for("update");
  if (!event) return null;
  const recipient = await authorizedHostedService(tx, account, event);
  if (!recipient || recipient.phone !== config.recipient) return null;
  const frame = JSON.stringify({
    messaging_product: "whatsapp",
    to: config.recipient.slice(1),
    type: "text",
    text: { body: sandboxReply, preview_url: false },
  });
  const attempt = randomUUID();
  // The existing source-event uniqueness constraint fences retries and concurrent calls.
  const [delivery] = await tx
    .insert(whatsappDeliveries)
    .values({
      workspaceId: account.workspaceId,
      accountId: account.id,
      recipientId: recipient.id,
      sourceEventId: event.id,
      consentEventId: recipient.consentEventId,
      kind: "reply",
      state: "handoff",
      attempts: 1,
      attemptToken: attempt,
      leaseUntil: new Date(now.valueOf() + 40_000),
      frame,
      frameDigest: hostedFrameDigest(frame),
      admissionRevision: expectedAdmissionRevision,
      resultCode: canaryCode,
    })
    .onConflictDoNothing()
    .returning({ id: whatsappDeliveries.id });
  if (!delivery) return null;
  await tx
    .update(whatsappEvents)
    .set({ state: "applied", resultCode: canaryCode })
    .where(eq(whatsappEvents.id, event.id));
  return { deliveryId: delivery.id, attempt, frame };
}

export async function runSandboxCanary(
  database: Pick<typeof db, "transaction">,
  config: SandboxCanaryConfig,
  transport: typeof fetch = fetch,
) {
  const reserved = await database.transaction((tx) =>
    reserveCanary(tx, config),
  );
  if (!reserved) return "no_eligible_ping";
  let messageId: string | undefined;
  try {
    const response = await transport(
      `https://graph.facebook.com/${config.access.graphVersion}/${sandboxPhoneNumberId}/messages`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          authorization: `Bearer ${config.access.token}`,
          "content-type": "application/json",
        },
        body: reserved.frame,
      },
    );
    if (response.ok) {
      const accepted = acceptance.safeParse(await response.json());
      if (
        accepted.success &&
        accepted.data.contacts[0].wa_id === config.recipient.slice(1)
      )
        messageId = accepted.data.messages[0].id;
    }
  } catch {
    // A request may have reached Meta. Do not infer failure or retry it.
  }
  const recorded = await database.transaction((tx) =>
    recordHostedDeliveryOutcome(
      tx,
      config.workspaceId,
      reserved.deliveryId,
      reserved.attempt,
      messageId
        ? { kind: "accepted", providerMessageId: messageId }
        : { kind: "ambiguous" },
    ),
  );
  return messageId && recorded ? "accepted" : "uncertain";
}
