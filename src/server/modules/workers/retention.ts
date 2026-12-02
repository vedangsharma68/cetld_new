import "server-only";
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { WorkerDb } from "./db";
import { inbox } from "./schema";

export const archivablePings = and(
  eq(inbox.kind, "ping"),
  eq(inbox.state, "done"),
  isNull(inbox.archivedAt),
  lte(inbox.finishedAt, sql`clock_timestamp() - interval '30 days'`),
);

export async function archiveTerminalPings(db: WorkerDb, limit: number) {
  return db.transaction(async (tx) => {
    // Archive only completed synthetic heartbeats. Preserve the row and key for replay.
    const eligible = await tx
      .select({ id: inbox.id })
      .from(inbox)
      .where(archivablePings)
      .orderBy(asc(inbox.finishedAt), asc(inbox.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (!eligible.length) return 0;
    const archived = await tx
      .update(inbox)
      .set({ archivedAt: sql`clock_timestamp()` })
      .where(
        inArray(
          inbox.id,
          eligible.map(({ id }) => id),
        ),
      )
      .returning({ id: inbox.id });
    return archived.length;
  });
}
