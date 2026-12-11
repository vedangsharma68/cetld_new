import { http } from "./http";
import type {
  AssistantProposal,
  AssistantProposalInput,
} from "@/shared/schemas/assistant-proposals.schema";
import type {
  AssistantInsight,
  AssistantInsightInput,
} from "@/shared/schemas/assistant-insights.schema";
export const assistantApi = {
  proposals: (workspaceId: string) =>
    http<AssistantProposal[]>(
      `/assistant/proposals?${new URLSearchParams({ workspaceId })}`,
    ),
  actOnProposal: (input: AssistantProposalInput) =>
    http<AssistantProposal>("/assistant/proposals", {
      method: "POST",
      body: JSON.stringify(input),
    }),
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
