"use client";
import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { invoicesApi } from "@/client/api/invoices.api";
import { qk } from "./query-keys";
import type { InvoiceFilters } from "@/shared/schemas/invoices.schema";
export const useInvoiceOverview = (workspaceId: string) =>
  useQuery({
    queryKey: qk.invoices.overview(workspaceId),
    queryFn: () => invoicesApi.overview(workspaceId),
    enabled: Boolean(workspaceId),
  });
export const useInvoice = (id: string) =>
  useQuery({
    queryKey: qk.invoices.detail(id),
    queryFn: () => invoicesApi.detail(id),
  });
export const useInvoices = (filters: InvoiceFilters) =>
  useQuery({
    queryKey: qk.invoices.list(filters),
    queryFn: () => invoicesApi.list(filters),
    enabled: Boolean(filters.workspaceId),
  });
export async function refreshAfterInvoiceCreation(cache: QueryClient) {
  const keys = [qk.invoices.all, qk.history.all];
  // An initial fetch can otherwise finish with a snapshot from before the
  // insert and satisfy the invalidation without fetching the new invoice.
  await Promise.all(keys.map((queryKey) => cache.cancelQueries({ queryKey })));
  await Promise.all(
    keys.map((queryKey) => cache.invalidateQueries({ queryKey })),
  );
}

export function useCreateInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: invoicesApi.create,
    onSuccess: () => refreshAfterInvoiceCreation(qc),
  });
}
export function useRemoveInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: invoicesApi.remove,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.invoices.all });
    },
  });
}
export function useUploadInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file }: { id: string; file: File }) =>
      invoicesApi.upload(id, file),
    meta: { errorHandledInline: true },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.invoices.all });
    },
  });
}
export const useDownloadInvoice = () =>
  useMutation({ mutationFn: invoicesApi.download });

export function useIssueInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: invoicesApi.issue,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.invoices.all });
    },
  });
}
