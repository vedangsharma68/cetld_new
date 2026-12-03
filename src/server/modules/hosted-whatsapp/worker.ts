import "server-only";
import { and, asc, eq, exists, isNotNull, or } from "drizzle-orm";
import {
  whatsappAccounts,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
} from "@/server/db/schema";
import type { db } from "@/server/db/client";
import { applyHostedDeliveryStatus, stageHostedStatusReply } from "./delivery";

export async function runHostedWhatsAppTick(
  database: Pick<typeof db, "transaction">,
) {
  return database.transaction(async (tx) => {
    const pending = await tx
      .select()
      .from(whatsappEvents)
      .where(
        or(
          eq(whatsappEvents.state, "pending"),
          and(
            eq(whatsappEvents.state, "held"),
            eq(whatsappEvents.kind, "status"),
            exists(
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
                    eq(
                      whatsappDeliveries.workspaceId,
                      whatsappEvents.workspaceId,
                    ),
                    eq(
                      whatsappDeliveries.providerMessageId,
                      whatsappEvents.providerId,
                    ),
                    isNotNull(whatsappDeliveries.acceptedAt),
                    eq(whatsappRecipients.phone, whatsappEvents.phone),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(asc(whatsappEvents.receivedAt), asc(whatsappEvents.id))
      .limit(10)
      .for("update", { skipLocked: true });
    let applied = 0;
    for (const event of pending) {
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
      const outcome =
        event.kind === "status"
          ? await applyHostedDeliveryStatus(tx, event)
          : account && (await stageHostedStatusReply(tx, account, event));
      await tx
        .update(whatsappEvents)
        .set({ state: outcome ? "applied" : "held" })
        .where(eq(whatsappEvents.id, event.id));
      if (outcome) applied++;
    }
    return { applied, held: pending.length - applied };
  });
}
