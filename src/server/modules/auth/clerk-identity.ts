import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, not, sql } from "drizzle-orm";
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
import { getClerkIdentity, type ClerkIdentity } from "./clerk-user";
import { providerDisplayName } from "@/shared/schemas/provider-name";
import { planBusinessCreation } from "../workspaces/business-create-plan";

type IdentityChange = ClerkIdentity | { id: string; deleted: true };
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function saveIdentityVersion(
  tx: Transaction,
  clerkUserId: string,
  updatedAtMs: number,
) {
  await tx
    .insert(clerkIdentitySync)
    .values({ clerkUserId, updatedAtMs })
    .onConflictDoUpdate({
      target: clerkIdentitySync.clerkUserId,
      set: { updatedAtMs },
    });
}

async function applyIdentity(
  tx: Transaction,
  identity: IdentityChange,
  deliveryId?: string,
) {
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
  const [linked] = await tx
    .select({
      id: users.id,
      banned: users.clerkBanned,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      webhookBanPending: users.clerkWebhookBanPending,
    })
    .from(users)
    .where(eq(users.clerkUserId, identity.id));
  const identityChanged =
    linked &&
    (linked.banned !== identity.banned ||
      (linked.emailVerifiedAt ? linked.email : null) !== identity.email);
  if (
    linked?.webhookBanPending ||
    (state?.updatedAtMs === identity.updatedAt &&
      (deliveryId || identityChanged))
  ) {
    // Snapshots fetched before locking can share a version or predate a pending
    // ban. Confirm Clerk's current state under the lock before reconciling.
    try {
      const current = await getClerkIdentity(identity.id);
      if (current.id !== identity.id || current.updatedAt < identity.updatedAt)
        throw new Error(
          "Clerk returned a stale identity during reconciliation",
        );
      identity = current;
    } catch (error) {
      if (!deliveryId || !identity.banned || !linked) throw error;

      // Commit the block with the signed version and leave the delivery open for retry.
      await saveIdentityVersion(tx, identity.id, identity.updatedAt);
      await tx
        .update(users)
        .set({ clerkBanPending: true, clerkWebhookBanPending: true })
        .where(and(eq(users.id, linked.id), not(users.clerkBanPending)));
      await tx
        .delete(clerkWebhookReceipts)
        .where(eq(clerkWebhookReceipts.id, deliveryId));
      return { error };
    }
  }

  await saveIdentityVersion(tx, identity.id, identity.updatedAt);

  if (identity.email) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${identity.email}, 5))`,
    );
  }
  const [emailOwner] = identity.email
    ? await tx
        .select({
          id: users.id,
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
        clerkBanPending: identity.banned
          ? false
          : sql`${users.clerkBanPending} and not ${users.clerkWebhookBanPending}`,
        clerkWebhookBanPending: false,
      })
      .where(eq(users.id, linked.id));
    return;
  }

  if (!identity.email) return;
  if (identity.externalId || emailOwner) {
    // An explicit migration binding must match an existing account and its
    // verified email. A mismatch must not provision a new account either.
    if (
      emailOwner &&
      emailOwner.id === identity.externalId &&
      !emailOwner.deletedAt
    ) {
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

export async function syncClerkIdentity(
  identity: IdentityChange,
  deliveryId?: string,
) {
  const failure = await db.transaction(async (tx) => {
    if (deliveryId) {
      const [receipt] = await tx
        .insert(clerkWebhookReceipts)
        .values({ id: deliveryId })
        .onConflictDoNothing()
        .returning({ id: clerkWebhookReceipts.id });
      if (!receipt) return;
    }
    return applyIdentity(tx, identity, deliveryId);
  });
  if (failure) throw failure.error;
}
