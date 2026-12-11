"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { assistantApi } from "@/client/api/assistant.api";
import { qk } from "./query-keys";
export function useAssistantHistory(workspaceId: string) {
  return useQuery({
    queryKey: qk.assistant(workspaceId),
    queryFn: () => assistantApi.list(workspaceId),
    enabled: Boolean(workspaceId),
  });
}
export function useAskAssistant() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: assistantApi.ask,
    onSuccess: (_, input) =>
      cache.invalidateQueries({ queryKey: qk.assistant(input.workspaceId) }),
  });
}
