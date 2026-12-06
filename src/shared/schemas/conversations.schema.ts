import { z } from "zod";

export const conversationFilters = z.object({
  workspaceId: z.uuid(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

export type ConversationEntry = {
  id: string;
  recipientId: string;
  invoiceId: string | null;
  name: string;
  phone: string;
  occurredAt: string;
  direction: "inbound" | "outbound";
  kind: "message" | "reply" | "reminder";
  status: string;
  body: string | null;
};

export type ConversationPage = {
  entries: ConversationEntry[];
  nextPage: number | null;
};
