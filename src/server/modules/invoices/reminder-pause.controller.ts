import "server-only";
import { getSessionUser } from "@/server/lib/auth";
import type { RouteContext } from "@/server/lib/handler";
import { ok } from "@/server/lib/response";
import { invoiceIdSchema } from "@/shared/schemas/invoices.schema";
import { pauseInvoiceReminders } from "./reminder-pause.service";

export async function pauseReminders(
  _request: Request,
  { params }: RouteContext,
) {
  const user = await getSessionUser();
  return ok(
    await pauseInvoiceReminders(
      user.id,
      invoiceIdSchema.parse((await params).id),
    ),
  );
}
