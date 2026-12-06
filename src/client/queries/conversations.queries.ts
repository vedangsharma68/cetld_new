"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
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
