import "server-only";
import { NotFoundError } from "@/server/lib/errors";
import { pauseOwnedInvoiceReminders } from "./reminder-pause.repository";

export async function pauseInvoiceReminders(userId: string, invoiceId: string) {
  const result = await pauseOwnedInvoiceReminders(userId, invoiceId);
  if (!result) throw new NotFoundError("Invoice");
  return result;
}
