import "server-only";
import { auth } from "@clerk/nextjs/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { syncClerkIdentity } from "@/server/modules/auth/clerk-identity";
import { getClerkIdentity } from "@/server/modules/auth/clerk-user";
import { ForbiddenError, UnauthorizedError } from "./errors";
import { userIsNotBanned } from "./user-ban";

export type SessionUser = {
  id: string;
  email: string;
  role: (typeof users.$inferSelect)["role"];
};

function findUser(clerkUserId: string) {
  return db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      active: sql<boolean>`${users.deletedAt} is null
        and ${users.emailVerifiedAt} is not null
        and ${userIsNotBanned}`,
    })
    .from(users)
    .where(eq(users.clerkUserId, clerkUserId))
    .limit(1);
}

export async function getSessionUser({
  refreshIdentity = false,
} = {}): Promise<SessionUser> {
  const { userId, sessionId } = await auth();
  if (!userId || !sessionId) throw new UnauthorizedError();

  let [user] = await findUser(userId);
  if (!user || (user.active && refreshIdentity)) {
    // First sign-in may beat the webhook. Invite claims also need the current email.
    try {
      await syncClerkIdentity(await getClerkIdentity(userId));
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        error.status === 404
      )
        throw new ForbiddenError();
      throw error;
    }
    [user] = await findUser(userId);
  }
  if (!user?.active) throw new ForbiddenError();
  return { id: user.id, email: user.email, role: user.role };
}

export function requireRole(
  user: SessionUser,
  roles: SessionUser["role"][],
): void {
  if (!roles.includes(user.role)) throw new ForbiddenError();
}
