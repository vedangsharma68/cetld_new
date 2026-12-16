"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { automationSettingsApi, settingsApi } from "@/client/api/settings.api";
import { qk } from "./query-keys";
export function useBusinessSettings(workspaceId: string) {
  return useQuery({
    queryKey: qk.settings.detail(workspaceId),
    queryFn: () => settingsApi.read(workspaceId),
    enabled: !!workspaceId,
  });
}
export function useUpdateBusinessSettings() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: settingsApi.update,
    onSuccess: (view) => {
      cache.setQueryData(qk.settings.detail(view.workspaceId), view);
      void cache.invalidateQueries({ queryKey: qk.workspaces.all });
      void cache.invalidateQueries({
        queryKey: qk.settings.automation(view.workspaceId),
      });
      void cache.invalidateQueries({
        queryKey: qk.invoices.overview(view.workspaceId),
      });
    },
  });
}

export function useAutomationSettings(workspaceId: string) {
  return useQuery({
    queryKey: qk.settings.automation(workspaceId),
    queryFn: () => automationSettingsApi.read(workspaceId),
    enabled: Boolean(workspaceId),
  });
}
export function useUpdateAutomationSettings() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: automationSettingsApi.update,
    onSuccess: (result, input) => {
      cache.setQueryData(
        qk.settings.automation(input.workspaceId),
        result.settings,
      );
      if (input.kind === "followUp") {
        void cache.invalidateQueries({
          queryKey: qk.conversations(input.workspaceId),
        });
        void cache.invalidateQueries({ queryKey: qk.invoices.all });
      }
    },
  });
}
