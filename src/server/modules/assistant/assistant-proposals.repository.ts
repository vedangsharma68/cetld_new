import "server-only";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { assistantDraftProposals as proposals } from "@/server/db/schema";
import type { OwnerTx } from "@/server/modules/workspaces/owner.repository";
import type { AssistantDraft } from "@/shared/schemas/assistant-proposals.schema";

export const assistantProposalRepository = {
  async lockWorkspace(tx: OwnerTx, workspaceId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId}, 91717))`,
    );
  },
  async clock(tx: OwnerTx) {
    const [row] = await tx.execute<{ now: string | Date }>(
      sql`select clock_timestamp() as now`,
    );
    return new Date(row!.now);
  },
  scoped(ownerId: string, workspaceId: string) {
    return and(
      eq(proposals.workspaceId, workspaceId),
      eq(proposals.ownerId, ownerId),
    );
  },
  async list(tx: OwnerTx, ownerId: string, workspaceId: string) {
    return tx
      .select()
      .from(proposals)
      .where(this.scoped(ownerId, workspaceId))
      .orderBy(desc(proposals.createdAt), desc(proposals.id))
      .limit(20);
  },
  async byRequest(
    tx: OwnerTx,
    ownerId: string,
    workspaceId: string,
    requestId: string,
  ) {
    const [row] = await tx
      .select()
      .from(proposals)
      .where(
        and(
          this.scoped(ownerId, workspaceId),
          eq(proposals.requestId, requestId),
        ),
      );
    return row;
  },
  async byId(tx: OwnerTx, ownerId: string, workspaceId: string, id: string) {
    const [row] = await tx
      .select()
      .from(proposals)
      .where(and(this.scoped(ownerId, workspaceId), eq(proposals.id, id)))
      .for("update");
    return row;
  },
  async pending(tx: OwnerTx, ownerId: string, workspaceId: string, now: Date) {
    const target = and(
      this.scoped(ownerId, workspaceId),
      eq(proposals.state, "pending"),
    );
    await tx
      .update(proposals)
      .set({ state: "expired" })
      .where(and(target, lte(proposals.expiresAt, now)));
    const [row] = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(target)
      .limit(1);
    return Boolean(row);
  },
  async prepare(
    tx: OwnerTx,
    values: {
      ownerId: string;
      workspaceId: string;
      requestId: string;
      inputDigest: string;
      draft: AssistantDraft;
      source: "form" | "model";
      expiresAt: Date;
    },
  ) {
    const [row] = await tx.insert(proposals).values(values).returning();
    return row!;
  },
  async resolve(
    tx: OwnerTx,
    row: typeof proposals.$inferSelect,
    invoiceId: string | null,
  ) {
    const [saved] = await tx
      .update(proposals)
      .set({ state: invoiceId ? "confirmed" : "cancelled", invoiceId })
      .where(
        and(
          this.scoped(row.ownerId, row.workspaceId),
          eq(proposals.id, row.id),
          eq(proposals.state, "pending"),
        ),
      )
      .returning();
    return saved!;
  },
};
