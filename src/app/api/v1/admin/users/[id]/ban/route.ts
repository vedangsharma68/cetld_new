import { clerkClient } from "@clerk/nextjs/server";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { getSessionUser, requireRole } from "@/server/lib/auth";
import { BadRequestError, NotFoundError } from "@/server/lib/errors";
import { withHandler } from "@/server/lib/handler";
import { noContent } from "@/server/lib/response";
import { syncClerkIdentity } from "@/server/modules/auth/clerk-identity";
import { fromClerkUser } from "@/server/modules/auth/clerk-user";

export const POST = withHandler(async (_request, { params }) => {
  const admin = await getSessionUser();
  requireRole(admin, ["admin"]);
  const target = z.uuid().safeParse((await params).id);
  if (!target.success || target.data === admin.id)
    throw new BadRequestError("Choose another user to ban");

  // Block token reuse immediately, including when the provider call needs a retry.
  const [user] = await db
    .update(users)
    .set({ clerkBanPending: true, clerkWebhookBanPending: false })
    .where(
      and(
        eq(users.id, target.data),
        isNotNull(users.clerkUserId),
        isNull(users.deletedAt),
      ),
    )
    .returning({ clerkUserId: users.clerkUserId });
  if (!user?.clerkUserId) throw new NotFoundError("User");

  const clerk = await clerkClient();
  // Clerk bans revoke every active session and prevent new sign-ins.
  const banned = await clerk.users.banUser(user.clerkUserId);
  if (!banned.banned) throw new Error("Clerk did not confirm the ban");
  await syncClerkIdentity(fromClerkUser(banned));
  return noContent();
});
