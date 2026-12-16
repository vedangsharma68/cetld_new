import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/server/db/client";
import { whatsappDeliveries } from "@/server/db/schema";
import { withLockedLifecycle } from "./lifecycle.repository";

export function pauseOwnedInvoiceReminders(userId: string, invoiceId: string) {
  return db.transaction((tx) =>
    withLockedLifecycle(tx, userId, invoiceId, async ({ invoice, store }) => {
      if (invoice.deletedAt) return null;
      if (invoice.followupState === "scheduled" || invoice.nextFollowUpAt) {
        const followupState =
          invoice.followupState === "cancelled" ? "cancelled" : "paused";
        await store.updateInvoice({
          followupState,
          nextFollowUpAt: null,
          automationVersion: invoice.automationVersion + 1n,
          metadata: {
            ...invoice.metadata,
            followup_state: followupState,
            next_follow_up_at: null,
          },
        });
      }

      // The same invoice lock gates the hosted worker's final admission and
      // outcome updates. Preserve jobs for which delivery may have begun.
      const target = and(
        eq(whatsappDeliveries.workspaceId, invoice.workspaceId),
        eq(whatsappDeliveries.invoiceId, invoice.id),
        eq(whatsappDeliveries.kind, "reminder"),
      );
      await tx
        .update(whatsappDeliveries)
        .set({ state: "blocked", resultCode: "OWNER_PAUSED_REMINDERS" })
        .where(and(target, eq(whatsappDeliveries.state, "queued")));
      const [unsettled] = await tx
        .select({ id: whatsappDeliveries.id })
        .from(whatsappDeliveries)
        .where(
          and(
            target,
            inArray(whatsappDeliveries.state, [
              "handoff",
              "ambiguous",
              "accepted",
            ]),
          ),
        )
        .limit(1);
      return { mayStillArrive: Boolean(unsettled) };
    }),
  );
}
