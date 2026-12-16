import "server-only";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { invoices } from "@/server/db/schema/invoices";
import type { WorkerTx } from "./db";

export function fixtureCustomerInvoiceNumber(text: string) {
  return /^invoice status ([a-z0-9][a-z0-9/_.-]{0,99})$/i.exec(text)?.[1];
}

export async function fixtureCustomerStatus(
  tx: WorkerTx,
  workspaceId: string,
  customerId: string,
  invoiceNumber: string,
) {
  const [invoice] = await tx
    .select({
      currency: invoices.currency,
      total: invoices.amount,
      paid: invoices.amountPaid,
      status: invoices.financialStatus,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, workspaceId),
        eq(invoices.customerId, customerId),
        eq(invoices.invoiceNumber, invoiceNumber),
        isNull(invoices.deletedAt),
        isNotNull(invoices.issuedAt),
        inArray(invoices.financialStatus, [
          "open",
          "sent",
          "overdue",
          "partially_paid",
          "paid",
        ]),
      ),
    )
    .for("share");
  if (!invoice) return "I couldn’t find that invoice in this WhatsApp account.";
  return `Invoice ${invoiceNumber} is ${invoice.status.replaceAll("_", " ")}. Total ${invoice.currency} ${invoice.total}. Paid ${invoice.currency} ${invoice.paid}.`;
}
