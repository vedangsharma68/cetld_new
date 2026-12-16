import type { ConversationPage } from "@/shared/schemas/conversations.schema";
import { http } from "./http";

export const conversationsApi = {
  pauseReminders: (invoiceId: string) =>
    http<{ mayStillArrive: boolean }>(
      `/invoices/${invoiceId}/pause-reminders`,
      { method: "POST" },
    ),
  list: (workspaceId: string, page: number) =>
    http<ConversationPage>(
      `/conversations?${new URLSearchParams({ workspaceId, page: String(page) })}`,
    ),
};
