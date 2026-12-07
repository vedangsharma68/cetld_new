"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "@/client/api/settings.api";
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
        queryKey: qk.invoices.overview(view.workspaceId),
      });
    },
  });
}
