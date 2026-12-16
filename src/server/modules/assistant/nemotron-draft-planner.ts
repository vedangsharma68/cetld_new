import "server-only";
import {
  createNemotronCompletion,
  nemotronApiKey,
} from "@/server/lib/nemotron";
import { createAssistantDraftPlanner } from "./assistant-draft-planner";

export function createNemotronDraftPlanner(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
) {
  return createAssistantDraftPlanner({
    generate: createNemotronCompletion(apiKey, fetchImpl),
  });
}

export const configuredDraftPlanner = nemotronApiKey
  ? createNemotronDraftPlanner(nemotronApiKey)
  : undefined;
