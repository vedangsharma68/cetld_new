import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  customers,
  users,
  workspaceMembers,
  workspaces,
} from "@/server/db/schema";
import { userIsNotBanned } from "@/server/lib/user-ban";
import type { WorkerTx } from "./db";
import {
  recipients,
  suppressions,
  workspaceSuppressions,
  type ConsentCategory,
} from "./schema";

export type FixtureRecipient = typeof recipients.$inferSelect;
type Scope = Pick<FixtureRecipient, "workspaceId"> & { recipientId: string };
export const fixtureClock = sql`clock_timestamp()`;

export async function fixtureOwnerBinding(
  tx: WorkerTx,
  recipient: Pick<FixtureRecipient, "workspaceId" | "ownerId" | "verifiedAt">,
) {
  if (!recipient.ownerId || !recipient.verifiedAt) return null;
  const [current] = await tx
    .select({ active: userIsNotBanned })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, workspaces.id),
        eq(workspaceMembers.userId, workspaces.ownerId),
        eq(workspaceMembers.role, "owner"),
      ),
    )
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        eq(workspaces.id, recipient.workspaceId),
        eq(workspaces.ownerId, recipient.ownerId),
        isNull(users.deletedAt),
        sql`${recipient.verifiedAt.toISOString()}::timestamptz <= ${fixtureClock}`,
      ),
    )
    .for("share");
  return current ?? null;
}

export async function verifiedFixtureOwner(
  tx: WorkerTx,
  recipient: Pick<FixtureRecipient, "workspaceId" | "ownerId" | "verifiedAt">,
) {
  return (await fixtureOwnerBinding(tx, recipient))?.active === true;
}

export async function fixtureCustomerMatches(
  tx: WorkerTx,
  recipient: Pick<
    FixtureRecipient,
    "workspaceId" | "customerId" | "fixturePhone"
  >,
) {
  if (!recipient.customerId) return false;
  const [customer] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, recipient.workspaceId),
        eq(customers.id, recipient.customerId),
        recipient.fixturePhone
          ? eq(customers.phone, recipient.fixturePhone)
          : undefined,
      ),
    )
    .for("share");
  return Boolean(customer);
}

export async function fixtureAuthority(
  tx: WorkerTx,
  scope: Scope,
  category: ConsentCategory,
) {
  const [row] = await tx
    .select({
      recipient: recipients,
      consented: sql<boolean>`${recipients.consentedAt} <= ${fixtureClock}`,
    })
    .from(recipients)
    .where(
      and(
        eq(recipients.workspaceId, scope.workspaceId),
        eq(recipients.id, scope.recipientId),
      ),
    )
    .for("share");
  const recipient = row?.recipient;
  if (!recipient) return { error: "BINDING_UNVERIFIED" } as const;
  if (recipient.revokedAt) return { error: "CONSENT_REVOKED" } as const;
  if (recipient.fixturePhone) {
    const [suppression] = await tx.execute<{ active: boolean }>(sql`
      select exists (select 1 from ${suppressions}
                     where ${suppressions.phone} = ${recipient.fixturePhone})
          or exists (select 1 from ${workspaceSuppressions}
                     where ${workspaceSuppressions.workspaceId} = ${recipient.workspaceId}
                     and ${workspaceSuppressions.phone} = ${recipient.fixturePhone}) as active`);
    if (suppression.active) return { error: "CONSENT_REVOKED" } as const;
  }
  if (!row.consented || !recipient.categories.includes(category))
    return { error: "CONSENT_UNVERIFIED" } as const;
  const audience = recipient.ownerId ? "owner" : "customer";
  const verified =
    audience === "owner"
      ? await verifiedFixtureOwner(tx, recipient)
      : await fixtureCustomerMatches(tx, recipient);
  if (!verified) return { error: "BINDING_UNVERIFIED" } as const;
  return { error: null, recipient, audience } as const;
}

export async function suppressFixturePhone(
  tx: WorkerTx,
  phone: string,
  sourceMessageId: string,
) {
  await tx
    .insert(suppressions)
    .values({ phone, sourceMessageId, suppressedAt: fixtureClock })
    .onConflictDoNothing();
  // These locks serialize the opt-out with the final fake dispatch check.
  await tx
    .update(recipients)
    .set({ revokedAt: fixtureClock })
    .where(
      and(eq(recipients.fixturePhone, phone), isNull(recipients.revokedAt)),
    );
}
