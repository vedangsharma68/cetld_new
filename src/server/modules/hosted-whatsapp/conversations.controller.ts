import "server-only";
import { getSessionUser } from "@/server/lib/auth";
import { ok } from "@/server/lib/response";
import { conversationFilters } from "@/shared/schemas/conversations.schema";
import { listConversations } from "./conversations.service";

export async function getConversations(request: Request) {
  const user = await getSessionUser();
  const { workspaceId, page } = conversationFilters.parse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  return ok(await listConversations(user.id, workspaceId, page));
}
