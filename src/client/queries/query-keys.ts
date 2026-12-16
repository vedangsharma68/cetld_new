import type { InvoiceFilters } from "@/shared/schemas/invoices.schema";
import type { CustomerFilters } from "@/shared/schemas/customers.schema";
export const qk = {
  assistantProposals: (workspaceId: string) =>
    ["assistant-proposals", workspaceId] as const,
  assistant: (workspaceId: string) =>
    ["assistant-insights", workspaceId] as const,
  history: {
    all: ["history"] as const,
    page: (kind: "payments" | "activity", workspaceId: string) =>
      ["history", kind, workspaceId] as const,
  },
  conversations: (workspaceId: string) =>
    ["conversations", workspaceId] as const,
  correctionHistory: {
    list: (workspaceId: string, invoiceId: string) =>
      ["correction-history", workspaceId, invoiceId] as const,
  },
  businessRecords: {
    list: (workspaceId: string, includeDeleted: boolean) =>
      ["business-records", workspaceId, includeDeleted] as const,
  },
  profile: { self: ["profile", "self"] as const },
  settings: {
    all: ["settings"] as const,
    detail: (workspaceId: string) => ["settings", workspaceId] as const,
    automation: (workspaceId: string) =>
      ["settings", workspaceId, "automation"] as const,
  },
  lifecycle: {
    all: ["invoice-lifecycle"] as const,
    state: (workspaceId: string) => ["invoice-lifecycle", workspaceId] as const,
  },
  workspaces: { all: ["workspaces"] as const },
  customers: {
    all: ["customers"] as const,
    list: (filters: CustomerFilters) => ["customers", "list", filters] as const,
    detail: (id: string) => ["customers", "detail", id] as const,
  },
  invoices: {
    all: ["invoices"] as const,
    overview: (workspaceId: string) =>
      ["invoices", "overview", workspaceId] as const,
    list: (filters: InvoiceFilters) => ["invoices", "list", filters] as const,
    detail: (id: string) => ["invoices", "detail", id] as const,
  },
};
