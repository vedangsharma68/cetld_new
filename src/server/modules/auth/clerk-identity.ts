import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import {
  clerkIdentitySync,
  clerkWebhookReceipts,
  profiles,
  users,
  workspaces,
  workspaceMembers,
  workspaceSettings,
} from "@/server/db/schema";
import { providerDisplayName } from "@/shared/schemas/provider-name";
import { planBusinessCreation } from "../workspaces/business-create-plan";

export type ClerkIdentity = {
  id: string;
  updatedAt: number;
  email: string | null;
  name: string;
  externalId: string | null;
  banned: boolean;
  businessName?: unknown;
};

type IdentityChange = ClerkIdentity | { id: string; deleted: true };
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function verifiedPrimaryEmail(
  addresses: { id: string; email: string; status?: string | null }[],
  primaryId: string | null,
) {
  const primary = addresses.find(({ id }) => id === primaryId);
  if (primary?.status !== "verified") return null;
  return z.email().safeParse(primary.email.trim().toLowerCase()).data ?? null;
}

async function applyIdentity(tx: Transaction, identity: IdentityChange) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${identity.id}, 8))`,
  );
  const [state] = await tx
    .select()
    .from(clerkIdentitySync)
    .where(eq(clerkIdentitySync.clerkUserId, identity.id));
  if (state?.deleted) return;

  if ("deleted" in identity) {
    await tx
      .insert(clerkIdentitySync)
      .values({ clerkUserId: identity.id, updatedAtMs: 0, deleted: true })
      .onConflictDoUpdate({
        target: clerkIdentitySync.clerkUserId,
        set: { deleted: true },
      });
    await tx
      .update(users)
      .set({ deletedAt: sql`coalesce(${users.deletedAt}, clock_timestamp())` })
      .where(eq(users.clerkUserId, identity.id));
    return;
  }

  if (state && state.updatedAtMs > identity.updatedAt) return;
  await tx
    .insert(clerkIdentitySync)
    .values({ clerkUserId: identity.id, updatedAtMs: identity.updatedAt })
    .onConflictDoUpdate({
      target: clerkIdentitySync.clerkUserId,
      set: { updatedAtMs: identity.updatedAt },
    });

  if (identity.email) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${identity.email}, 5))`,
    );
  }
  const [linked] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.clerkUserId, identity.id));
  const [emailOwner] = identity.email
    ? await tx
        .select({
          id: users.id,
          clerkUserId: users.clerkUserId,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.email, identity.email))
    : [];

  if (linked) {
    const verified =
      identity.email && (!emailOwner || emailOwner.id === linked.id);
    await tx
      .update(users)
      .set({
        email: verified ? identity.email! : undefined,
        emailVerifiedAt: verified
          ? sql`coalesce(${users.emailVerifiedAt}, clock_timestamp())`
          : null,
        clerkBanned: identity.banned,
        clerkBanPending: identity.banned ? false : undefined,
      })
      .where(eq(users.id, linked.id));
    return;
  }

  if (!identity.email) return;
  if (emailOwner) {
    // externalId is set by a trusted Clerk backend operator during migration.
    if (emailOwner.id === identity.externalId && !emailOwner.deletedAt) {
      await tx
        .update(users)
        .set({
          clerkUserId: identity.id,
          clerkBanned: identity.banned,
          emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, clock_timestamp())`,
        })
        .where(and(eq(users.id, emailOwner.id), isNull(users.clerkUserId)));
    }
    return;
  }

  const name = providerDisplayName(identity.name);
  const [user] = await tx
    .insert(users)
    .values({
      clerkUserId: identity.id,
      email: identity.email,
      emailVerifiedAt: sql`clock_timestamp()`,
      clerkBanned: identity.banned,
      name,
    })
    .returning({ id: users.id });
  await tx.insert(profiles).values({ userId: user.id, fullName: name });

  const businessName = z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((name) => !name.includes(String.fromCharCode(0)))
    .safeParse(identity.businessName).data;
  const business = planBusinessCreation(
    businessName ?? "My business",
    randomUUID(),
  );
  const [workspace] = await tx
    .insert(workspaces)
    .values({ ownerId: user.id, ...business })
    .returning({ id: workspaces.id });
  await tx
    .insert(workspaceMembers)
    .values({ workspaceId: workspace.id, userId: user.id, role: "owner" });
  await tx
    .insert(workspaceSettings)
    .values({ workspaceId: workspace.id, businessName: business.name });
}

export function syncClerkIdentity(
  identity: IdentityChange,
  deliveryId?: string,
) {
  return db.transaction(async (tx) => {
    if (deliveryId) {
      const [receipt] = await tx
        .insert(clerkWebhookReceipts)
        .values({ id: deliveryId })
        .onConflictDoNothing()
        .returning({ id: clerkWebhookReceipts.id });
      if (!receipt) return;
    }
    await applyIdentity(tx, identity);
  });
}
