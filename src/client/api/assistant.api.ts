import { http } from "./http";
import type {
  AssistantInsight,
  AssistantInsightInput,
} from "@/shared/schemas/assistant-insights.schema";
export const assistantApi = {
  list: (workspaceId: string) =>
    http<AssistantInsight[]>(
      `/assistant?${new URLSearchParams({ workspaceId })}`,
    ),
  ask: (input: AssistantInsightInput) =>
    http<AssistantInsight>("/assistant", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
