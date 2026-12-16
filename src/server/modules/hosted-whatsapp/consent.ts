import "server-only";
import { and, desc, eq, gt, gte, isNull, lte, or, sql } from "drizzle-orm";
import {
  whatsappAccounts,
  whatsappConsentGrants,
  whatsappEvents,
  whatsappRecipients,
  whatsappSuppressions,
} from "@/server/db/schema";
import type { HostedTx } from "./scope";

type Account = typeof whatsappAccounts.$inferSelect;
type Recipient = typeof whatsappRecipients.$inferSelect;
type Category = typeof whatsappConsentGrants.$inferSelect.category;
const commands: Record<Category, string> = {
  service: "START CETLD SERVICE",
  reminder: "START CETLD REMINDERS",
};

export function hostedConsentCommand(text: string): Category | null {
  const normalized = text.trim().toUpperCase();
  return normalized === commands.service
    ? "service"
    : normalized === commands.reminder
      ? "reminder"
      : null;
}

export async function hostedConsentProof(
  tx: HostedTx,
  account: Account,
  recipient: Recipient,
  category: Category,
  through: { providerTimestamp: Date; receivedAt: Date },
  expected?: string,
) {
  const [grant] = await tx
    .select({ id: whatsappConsentGrants.eventId })
    .from(whatsappConsentGrants)
    .innerJoin(
      whatsappEvents,
      eq(whatsappEvents.id, whatsappConsentGrants.eventId),
    )
    .leftJoin(
      whatsappSuppressions,
      and(
        eq(whatsappSuppressions.accountId, account.id),
        eq(whatsappSuppressions.phone, recipient.phone),
      ),
    )
    .where(
      and(
        eq(whatsappConsentGrants.accountId, account.id),
        eq(whatsappConsentGrants.workspaceId, account.workspaceId),
        eq(whatsappConsentGrants.recipientId, recipient.id),
        eq(whatsappConsentGrants.category, category),
        expected ? eq(whatsappConsentGrants.eventId, expected) : undefined,
        eq(whatsappEvents.phone, recipient.phone),
        eq(whatsappEvents.kind, "message"),
        eq(whatsappEvents.state, "applied"),
        eq(whatsappEvents.resultCode, "EXPLICIT_OPT_IN"),
        sql`${whatsappEvents.payload}->>'message_type' = 'text' and upper(btrim(${whatsappEvents.payload}->>'message_text')) = ${commands[category]}`,
        gte(whatsappEvents.providerTimestamp, account.intakeSince),
        gte(whatsappEvents.providerTimestamp, recipient.verifiedAt),
        lte(whatsappEvents.providerTimestamp, through.providerTimestamp),
        lte(whatsappEvents.receivedAt, through.receivedAt),
        or(
          isNull(whatsappSuppressions.eventId),
          gt(
            whatsappEvents.providerTimestamp,
            whatsappSuppressions.suppressedAt,
          ),
        ),
      ),
    )
    .orderBy(desc(whatsappEvents.receivedAt), desc(whatsappEvents.id))
    .limit(1);
  return grant?.id ?? null;
}
