import "server-only";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  isOfflineReviewListBody,
  OFFLINE_REVIEW_LIST_LABEL,
} from "../../../../automation/whatsapp/public-reply-copy.mjs";
import { isOfflineReviewChoiceList } from "../../../../automation/whatsapp/owner-action-buttons.mjs";
import { prepareWhatsAppDispatch } from "../../../../automation/whatsapp/private-dispatch.mjs";
import type { WorkerTx } from "./db";
import { inbox, privacyFixtures, recipients } from "./schema";

export type ReplyScope = {
  workspaceId: string;
  recipientId: string;
  key: string;
};
export const frameDigest = (frame: string) =>
  createHash("sha256").update(frame).digest("hex");

export function fixtureFrame(phone: string, content: Record<string, unknown>) {
  return JSON.stringify({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: phone.slice(1),
    ...content,
  });
}

export async function fixtureServiceReply(tx: WorkerTx, scope: ReplyScope) {
  const [intent] = await tx
    .select({
      body: inbox.replyText,
      buttons: inbox.replyButtons,
      input: inbox.actionInput,
      proof: inbox.callbackDigest,
      from: recipients.fixturePhone,
      ownerId: recipients.ownerId,
      inWindow: sql<boolean>`
      ${inbox.createdAt} <= clock_timestamp()
      and (${inbox.providerTimestamp} is null or ${inbox.providerTimestamp} <= clock_timestamp())
      and least(${inbox.createdAt}, ${inbox.providerTimestamp}) > clock_timestamp() - interval '24 hours'`,
    })
    .from(inbox)
    .innerJoin(
      recipients,
      and(
        eq(inbox.workspaceId, recipients.workspaceId),
        eq(inbox.recipientId, recipients.id),
      ),
    )
    .where(
      and(
        eq(inbox.id, scope.key),
        eq(inbox.workspaceId, scope.workspaceId),
        eq(inbox.recipientId, scope.recipientId),
      ),
    )
    .for("share");
  if (
    !intent?.body ||
    intent.body.length > 3790 ||
    !intent.from ||
    !intent.proof ||
    !/^[a-f0-9]{64}$/.test(intent.proof)
  )
    return null;
  if (intent.buttons?.length) {
    if (
      !intent.ownerId ||
      intent.body.length > 1024 ||
      !isOfflineReviewListBody(intent.body) ||
      !isOfflineReviewChoiceList(intent.buttons)
    )
      return null;
    return {
      ...intent,
      frame: fixtureFrame(intent.from, {
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: intent.body },
          action: {
            button: OFFLINE_REVIEW_LIST_LABEL,
            sections: [{ rows: intent.buttons }],
          },
        },
      }),
    };
  }
  return {
    ...intent,
    frame: fixtureFrame(intent.from, {
      type: "text",
      text: { preview_url: false, body: intent.body },
    }),
  };
}

// The same production guard admits the exact serialized transport frame.
// The adapter can read only the explicit snapshot for this fixture scope.
export async function admitFixtureFrame(
  tx: WorkerTx,
  scope: ReplyScope,
  phone: string,
  frame: string,
  audience: "owner" | "customer",
) {
  const admit = await prepareWhatsAppDispatch({
    workspaceId: scope.workspaceId,
    phone,
    supabase: {
      async rpc(name, args) {
        if (
          name !== "whatsapp_dispatch_privacy_snapshot" ||
          args.p_workspace_id !== scope.workspaceId ||
          args.p_phone !== phone
        )
          return { data: null };
        const [fixture] = await tx
          .select({ snapshot: privacyFixtures.snapshot })
          .from(privacyFixtures)
          .where(
            and(
              eq(privacyFixtures.workspaceId, scope.workspaceId),
              eq(privacyFixtures.recipientId, scope.recipientId),
            ),
          )
          .for("share");
        return { data: fixture ? { ...fixture.snapshot, files: [] } : null };
      },
    },
  });
  admit(JSON.parse(frame), { audience });
}
