import { http } from "./http";
import type {
  ActivityEntry,
  HistoryPage,
  PaymentEntry,
} from "@/shared/schemas/history.schema";

function search(workspaceId: string, pageSize: number, before?: string | null) {
  const params = new URLSearchParams({
    workspaceId,
    pageSize: String(pageSize),
  });
  if (before) params.set("before", before);
  return params;
}

export const historyApi = {
  payments: (workspaceId: string, before?: string | null) =>
    http<HistoryPage<PaymentEntry>>(
      `/payments?${search(workspaceId, 25, before)}`,
    ),
  activity: (workspaceId: string, before?: string | null) =>
    http<HistoryPage<ActivityEntry>>(
      `/activity?${search(workspaceId, 5, before)}`,
    ),
};
