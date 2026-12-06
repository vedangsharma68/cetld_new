import type { ConversationPage } from "@/shared/schemas/conversations.schema";
import { http } from "./http";

export const conversationsApi = {
  list: (workspaceId: string, page: number) =>
    http<ConversationPage>(
      `/conversations?${new URLSearchParams({ workspaceId, page: String(page) })}`,
    ),
};
