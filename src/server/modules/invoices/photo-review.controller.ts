import "server-only";
import { getSessionUser } from "@/server/lib/auth";
import { ok } from "@/server/lib/response";
import { invoiceOverviewInput } from "@/shared/schemas/invoice-overview.schema";
import { reviewInvoicePhoto } from "./photo-review.service";

export async function reviewPhoto(request: Request) {
  const user = await getSessionUser();
  const { workspaceId } = invoiceOverviewInput.parse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  return ok(await reviewInvoicePhoto(user.id, workspaceId, request));
}
