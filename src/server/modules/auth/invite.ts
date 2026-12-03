import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import { signupInvites, users, workspaceMembers } from "@/server/db/schema";
import { NotFoundError } from "@/server/lib/errors";

export const inviteCode = z.string().regex(/^[a-f0-9]{64}$/);

export async function acceptWorkspaceInvite(userId: string, code: string) {
  const codeHash = createHash("sha256").update(code).digest("hex");
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: users.email })
      .from(users)
      .where(
        and(
          eq(users.id, userId),
          isNull(users.deletedAt),
          sql`${users.emailVerifiedAt} is not null
          and not ${users.clerkBanned}
          and not ${users.clerkBanPending}
          and (${users.bannedUntil} is null or ${users.bannedUntil} <= clock_timestamp())`,
        ),
      )
      .for("share");
    const [invite] = await tx
      .select()
      .from(signupInvites)
      .where(eq(signupInvites.codeHash, codeHash))
      .for("update");
    if (
      !user ||
      !invite ||
      invite.email.trim().toLowerCase() !== user.email ||
      invite.revokedAt
    )
      throw new NotFoundError("Invitation");
    if (invite.consumedAt) {
      if (invite.consumedBy !== userId) throw new NotFoundError("Invitation");
      return { workspaceId: invite.workspaceId };
    }

    const [consumed] = await tx
      .update(signupInvites)
      .set({ consumedAt: sql`clock_timestamp()`, consumedBy: userId })
      .where(
        and(
          eq(signupInvites.id, invite.id),
          sql`${signupInvites.expiresAt} > clock_timestamp()`,
        ),
      )
      .returning({ workspaceId: signupInvites.workspaceId });
    if (!consumed) throw new NotFoundError("Invitation");
    if (consumed.workspaceId)
      await tx
        .insert(workspaceMembers)
        .values({
          userId,
          workspaceId: consumed.workspaceId,
          role: "member",
        })
        .onConflictDoNothing();
    return consumed;
  });
}
