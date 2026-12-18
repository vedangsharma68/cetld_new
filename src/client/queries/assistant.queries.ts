"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { assistantApi } from "@/client/api/assistant.api";
import { qk } from "./query-keys";
import { refreshAfterInvoiceCreation } from "./invoices.queries";
export function useAssistantHistory(workspaceId: string) {
  return useQuery({
    queryKey: qk.assistant(workspaceId),
    queryFn: () => assistantApi.list(workspaceId),
    enabled: Boolean(workspaceId),
    meta: { inlineError: true },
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

export function useAssistantProposals(workspaceId: string) {
  return useQuery({
    queryKey: qk.assistantProposals(workspaceId),
    queryFn: () => assistantApi.proposals(workspaceId),
    enabled: Boolean(workspaceId),
    meta: { inlineError: true },
  });
}
export function useAssistantProposalAction() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: assistantApi.actOnProposal,
    onSuccess: async (_, input) => {
      const proposals = cache.invalidateQueries({
        queryKey: qk.assistantProposals(input.workspaceId),
      });
      if (input.action === "confirm") {
        await refreshAfterInvoiceCreation(cache);
      }
      await proposals;
    },
  });
}
