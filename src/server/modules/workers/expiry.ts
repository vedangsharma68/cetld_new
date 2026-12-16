import "server-only";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { invoiceLifecycleProposals as proposals } from "@/server/db/schema/invoice-lifecycle";
import type { WorkerDb } from "./db";

export const pendingActionsDue = and(
  eq(proposals.state, "pending"),
  lte(proposals.expiresAt, sql`clock_timestamp()`),
);

export async function expirePending(db: WorkerDb, limit: number) {
  return db.transaction(async (tx) => {
    const expired = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(pendingActionsDue)
      .orderBy(asc(proposals.expiresAt), asc(proposals.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (!expired.length) return 0;
    const updated = await tx
      .update(proposals)
      .set({ state: "expired" })
      .where(
        inArray(
          proposals.id,
          expired.map(({ id }) => id),
        ),
      )
      .returning({ id: proposals.id });
    return updated.length;
  });
}
