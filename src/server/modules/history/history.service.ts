import "server-only";
import { NotFoundError } from "@/server/lib/errors";
import type {
  HistoryFilters,
  HistoryKind,
  HistoryPage,
} from "@/shared/schemas/history.schema";
import {
  readPaymentHistory,
  readWorkspaceActivity,
} from "./history.repository";

function page<T extends { id: string; occurredAt: string }>(
  rows: T[] | null,
  size: number,
  kind: (row: T) => HistoryKind,
): HistoryPage<T> {
  if (!rows) throw new NotFoundError("Workspace history");
  const entries = rows.slice(0, size);
  const last = entries.at(-1);
  return {
    entries,
    nextCursor:
      last && rows.length > size
        ? `${last.occurredAt}|${kind(last)}|${last.id}`
        : null,
  };
}

export const historyService = {
  async payments(userId: string, filters: HistoryFilters) {
    if (filters.before && filters.before.kind !== "payment_recorded")
      throw new NotFoundError("Workspace history");
    return page(
      await readPaymentHistory(userId, filters),
      filters.pageSize,
      () => "payment_recorded",
    );
  },
  async activity(userId: string, filters: HistoryFilters) {
    return page(
      await readWorkspaceActivity(userId, filters),
      filters.pageSize,
      (entry) => entry.kind,
    );
  },
};
