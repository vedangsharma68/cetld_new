import "server-only";
import { z } from "zod";
import { NotFoundError } from "@/server/lib/errors";
import type { ConversationPage } from "@/shared/schemas/conversations.schema";
import { readOwnedConversations } from "./conversations.repository";

const replyFrame = z.union([
  z.object({ type: z.literal("text"), text: z.object({ body: z.string() }) }),
  z.object({
    type: z.literal("interactive"),
    interactive: z.object({ body: z.object({ text: z.string() }) }),
  }),
]);

function visibleReply(frame: string) {
  try {
    const result = replyFrame.safeParse(JSON.parse(frame));
    if (!result.success) return null;
    return (
      result.data.type === "text"
        ? result.data.text.body
        : result.data.interactive.body.text
    ).slice(0, 4096);
  } catch {
    return null;
  }
}

export async function listConversations(
  userId: string,
  workspaceId: string,
  page: number,
): Promise<ConversationPage> {
  const pageSize = 25;
  const rows = await readOwnedConversations(
    userId,
    workspaceId,
    (page - 1) * pageSize,
    pageSize + 1,
  );
  if (!rows) throw new NotFoundError("Conversations");
  return {
    entries: rows.slice(0, pageSize).map(({ frame, ...entry }) => ({
      ...entry,
      body: frame ? visibleReply(frame) : entry.body,
    })),
    nextPage: rows.length > pageSize && page < 10000 ? page + 1 : null,
  };
}
