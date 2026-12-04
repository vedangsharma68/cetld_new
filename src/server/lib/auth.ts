import "server-only";
import { auth } from "@clerk/nextjs/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { syncClerkIdentity } from "@/server/modules/auth/clerk-identity";
import { getClerkSessionIdentity } from "@/server/modules/auth/clerk-user";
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

  const [existing] = await findUser(userId);
  if (existing && !existing.active) throw new ForbiddenError();

  // A signed token can outlive an account lock. Check Clerk on every protected
  // request and leave ban reconciliation to the verified webhook or admin flow.
  const identity = await getClerkSessionIdentity(userId).catch(
    (error: unknown) => {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        error.status === 404
      )
        throw new ForbiddenError();
      throw error;
    },
  );
  if (!identity?.email) throw new ForbiddenError();

  if (!existing || refreshIdentity) await syncClerkIdentity(identity);
  // A local ban or a verified email change can commit while Clerk is responding.
  const [user] = await findUser(userId);
  if (!user?.active || user.email !== identity.email)
    throw new ForbiddenError();
  return { id: user.id, email: user.email, role: user.role };
}

export function requireRole(
  user: SessionUser,
  roles: SessionUser["role"][],
): void {
  if (!roles.includes(user.role)) throw new ForbiddenError();
}
