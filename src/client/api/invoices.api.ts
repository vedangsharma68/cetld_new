import { http, httpPaginated } from "./http";
import { ApiClientError } from "@/client/lib/errors";
import type {
  Invoice,
  InvoiceFilters,
  ListedInvoice,
  CreateInvoiceInput,
} from "@/shared/schemas/invoices.schema";
import type { InvoiceOverview } from "@/shared/schemas/invoice-overview.schema";
import type { InvoicePhotoReview } from "@/shared/schemas/invoice-photo-review.schema";
export const invoicesApi = {
  detail: (id: string) => http<Invoice>(`/invoices/${encodeURIComponent(id)}`),
  overview: (workspaceId: string) =>
    http<InvoiceOverview>(
      `/invoices/overview?${new URLSearchParams({ workspaceId })}`,
    ),
  list: (f: InvoiceFilters) =>
    httpPaginated<ListedInvoice>(
      `/invoices?${new URLSearchParams(
        Object.entries(f)
          .filter(([, value]) => value !== undefined)
          .map(([k, v]) => [k, String(v)]),
      )}`,
    ),
  create: (input: CreateInvoiceInput) =>
    http<Invoice>("/invoices", { method: "POST", body: JSON.stringify(input) }),
  reviewPhoto: (workspaceId: string, photo: File, signal: AbortSignal) =>
    http<InvoicePhotoReview>(
      `/invoices/photo-review?${new URLSearchParams({ workspaceId })}`,
      {
        method: "POST",
        headers: { "Content-Type": photo.type },
        body: photo,
        signal,
      },
    ),
  remove: (id: string) => http<void>(`/invoices/${id}`, { method: "DELETE" }),
  issue: (id: string) =>
    http<Invoice>(`/invoices/${id}/issue`, { method: "POST" }),
  download: (id: string) =>
    http<{ url: string; expiresIn: number }>(`/invoices/${id}/download-url`),
  async upload(id: string, file: File) {
    const signed = await http<{
      signedUrl: string;
      token: string;
      path: string;
    }>(`/invoices/${id}/upload-url`, {
      method: "POST",
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      }),
    });
    let response: Response;
    try {
      response = await fetch(signed.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type, "x-upsert": "false" },
        body: file,
      });
    } catch {
      throw new ApiClientError(0, "NETWORK_ERROR", "Upload connection failed");
    }
    if (!response.ok)
      throw new ApiClientError(
        502,
        "STORAGE_UNAVAILABLE",
        "Invoice attachment upload failed",
      );
    return http<Invoice>(`/invoices/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "uploaded" }),
    });
  },
};
