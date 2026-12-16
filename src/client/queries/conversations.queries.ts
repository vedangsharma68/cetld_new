"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { conversationsApi } from "@/client/api/conversations.api";
import { qk } from "./query-keys";

export function useConversations(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: qk.conversations(workspaceId),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => conversationsApi.list(workspaceId, pageParam),
    getNextPageParam: (page) => page.nextPage ?? undefined,
  });
}

export function usePauseReminders(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: conversationsApi.pauseReminders,
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: qk.conversations(workspaceId),
      });
      void client.invalidateQueries({ queryKey: qk.invoices.all });
    },
  });
}
