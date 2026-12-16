import "server-only";
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { db } from "@/server/db/client";
import { userIsNotBanned } from "@/server/lib/user-ban";
import {
  customers,
  users,
  whatsappRecipients,
  workspaces,
  workspaceMembers,
} from "@/server/db/schema";

export type HostedTx = Pick<
  Parameters<Parameters<typeof db.transaction>[0]>[0],
  "select" | "insert" | "update" | "execute"
>;

export async function lockWhatsAppPhone(
  tx: HostedTx,
  accountId: string,
  phone: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${accountId + ":" + phone}, 624))`,
  );
}

export async function whatsAppRecipientBinding(
  tx: HostedTx,
  accountId: string,
  workspaceId: string,
  phone: string,
) {
  const [recipient] = await tx
    .select()
    .from(whatsappRecipients)
    .where(
      and(
        eq(whatsappRecipients.accountId, accountId),
        eq(whatsappRecipients.workspaceId, workspaceId),
        eq(whatsappRecipients.phone, phone),
        lte(whatsappRecipients.verifiedAt, sql`clock_timestamp()`),
      ),
    )
    .for("share");
  if (!recipient) return null;

  if (recipient.ownerId) {
    const [owner] = await tx
      .select({ active: userIsNotBanned })
      .from(workspaces)
      .innerJoin(users, eq(users.id, workspaces.ownerId))
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, workspaces.id),
          eq(workspaceMembers.userId, users.id),
          eq(workspaceMembers.role, "owner"),
        ),
      )
      .where(
        and(
          eq(workspaces.id, workspaceId),
          eq(users.id, recipient.ownerId),
          isNull(users.deletedAt),
          isNotNull(users.emailVerifiedAt),
        ),
      )
      .for("share");
    return owner ? { recipient, active: owner.active } : null;
  }

  const [customer] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, workspaceId),
        eq(customers.id, recipient.customerId!),
        eq(customers.phone, phone),
      ),
    )
    .for("share");
  return customer ? { recipient, active: true } : null;
}

export async function currentWhatsAppRecipient(
  tx: HostedTx,
  accountId: string,
  workspaceId: string,
  phone: string,
) {
  const binding = await whatsAppRecipientBinding(
    tx,
    accountId,
    workspaceId,
    phone,
  );
  return binding?.active ? binding.recipient : null;
}
