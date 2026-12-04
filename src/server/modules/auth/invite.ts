import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import { signupInvites, users, workspaceMembers } from "@/server/db/schema";
import { NotFoundError } from "@/server/lib/errors";
import { userIsNotBanned } from "@/server/lib/user-ban";

export const inviteCode = z.string().regex(/^[a-f0-9]{64}$/);

export async function acceptWorkspaceInvite(
  userId: string,
  code: string,
  verifiedEmail: string,
) {
  const codeHash = createHash("sha256").update(code).digest("hex");
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: users.email })
      .from(users)
      .where(
        and(
          eq(users.id, userId),
          isNull(users.deletedAt),
          isNotNull(users.emailVerifiedAt),
          userIsNotBanned,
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
      user.email !== verifiedEmail ||
      // Legacy signup codes carry no workspace authority. Leave them unspent.
      !invite?.workspaceId ||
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
      .returning({ id: signupInvites.id });
    if (!consumed) throw new NotFoundError("Invitation");
    await tx
      .insert(workspaceMembers)
      .values({ userId, workspaceId: invite.workspaceId, role: "member" })
      .onConflictDoNothing();
    return { workspaceId: invite.workspaceId };
  });
}
