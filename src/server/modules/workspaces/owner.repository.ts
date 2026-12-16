import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db/client";
import { workspaceMembers, workspaces } from "@/server/db/schema";
import { NotFoundError } from "@/server/lib/errors";

export type OwnerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export function withWorkspaceOwner<T>(
  userId: string,
  workspaceId: string,
  resource: string,
  run: (tx: OwnerTx) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, workspaces.id),
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.role, "owner"),
        ),
      )
      .where(
        and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)),
      )
      .for("share");
    if (!owned) throw new NotFoundError(resource);
    return run(tx);
  });
}
