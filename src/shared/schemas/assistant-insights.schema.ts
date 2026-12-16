import { z } from "zod";
export const assistantPrompts = {
  priorities: "What needs my attention today?",
  monthly_collections: "Summarize collections this month.",
} as const;
export const assistantInsightInput = z
  .object({
    workspaceId: z.uuid(),
    requestId: z.uuid(),
    prompt: z.enum(["priorities", "monthly_collections"]),
  })
  .strict();
export type AssistantInsightInput = z.infer<typeof assistantInsightInput>;
export type AssistantInsight = {
  id: string;
  prompt: AssistantInsightInput["prompt"];
  answer: string;
  createdAt: string;
};
