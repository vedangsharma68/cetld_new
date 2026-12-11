"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { historyApi } from "@/client/api/history.api";
import { qk } from "./query-keys";

export function usePaymentsHistory(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: qk.history.page("payments", workspaceId),
    queryFn: ({ pageParam }) => historyApi.payments(workspaceId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(workspaceId),
  });
}

export function useActivityHistory(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: qk.history.page("activity", workspaceId),
    queryFn: ({ pageParam }) => historyApi.activity(workspaceId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(workspaceId),
  });
}
