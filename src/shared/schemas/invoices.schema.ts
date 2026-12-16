import { z } from "zod";
import { exactMoneySchema } from "./exact-money";
import { SUPPORTED_TWO_DECIMAL_CURRENCIES } from "../../../currency-contract.mjs";
export const invoiceIdSchema = z.uuid();
export const createInvoiceSchema = z
  .object({
    workspaceId: z.uuid(),
    customerId: z.uuid().nullable().optional(),
    invoiceNumber: z.string().trim().max(100),
    amount: exactMoneySchema,
    currency: z.enum(SUPPORTED_TWO_DECIMAL_CURRENCIES),
    issueDate: z.iso.date().nullable().optional(),
    dueDate: z.iso.date().nullable().optional(),
  })
  .strict();
export const invoiceFiltersSchema = z.object({
  workspaceId: z.uuid(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  upcoming: z.enum(["all", "open", "overdue", "due-today"]).optional(),
  ledgerStatus: z
    .enum(["all", "open", "overdue", "due-today", "paid"])
    .optional(),
  search: z.string().trim().max(100).optional(),
});
export const invoiceUploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(254),
    mimeType: z.string(),
    size: z.number().int().positive(),
  })
  .strict();
export const finalizeInvoiceSchema = z
  .object({ status: z.literal("uploaded") })
  .strict();
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type InvoiceFilters = z.infer<typeof invoiceFiltersSchema>;
export type InvoiceUploadInput = z.infer<typeof invoiceUploadSchema>;
export const invoiceSchema = createInvoiceSchema.extend({
  id: z.uuid(),
  ownerId: z.uuid(),
  customerId: z.uuid().nullable(),
  status: z.enum(["pending_upload", "uploaded"]),
  amountPaid: z.string(),
  financialStatus: z.enum([
    "draft",
    "open",
    "partially_paid",
    "sent",
    "overdue",
    "paid",
    "void",
    "cancelled",
  ]),
  filePath: z.string().nullable(),
  originalFileName: z.string().nullable(),
  fileSize: z.number().nullable(),
  mimeType: z.string().nullable(),
  uploadedAt: z.string().nullable(),
  createdAt: z.string(),
  issueDate: z.string().nullable(),
  issuedAt: z.string().nullable().optional(),
  dueDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
});
export type Invoice = z.infer<typeof invoiceSchema>;
export type ListedInvoice = Invoice & {
  customerName: string | null;
  displayStatus:
    "Open" | "Overdue" | "Due today" | "Draft" | "Paid" | "Void" | "Cancelled";
};
