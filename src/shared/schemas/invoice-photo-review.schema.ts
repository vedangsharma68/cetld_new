import { z } from "zod";
import { exactMoneySchema } from "./exact-money";
import { createInvoiceSchema } from "./invoices.schema";

export const invoicePhotoReviewLimit = 3 * 1024 * 1024;

export const invoicePhotoReviewSchema = z.object({
  invoiceNumber: z.string().trim().min(1).max(100).nullable(),
  amount: exactMoneySchema.nullable(),
  currency: createInvoiceSchema.shape.currency.nullable(),
  customerName: z.string().trim().min(1).max(200).nullable(),
  issueDate: z.iso.date().nullable(),
  dueDate: z.iso.date().nullable(),
});

export type InvoicePhotoReview = z.infer<typeof invoicePhotoReviewSchema>;
