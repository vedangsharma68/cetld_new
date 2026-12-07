import "server-only";
import { extractInvoiceOffline } from "../../../../ai/extraction.mjs";
import { preservePrintedMoney } from "../workers/printed-money";
import { invoiceFileSignatureMatches } from "@/shared/invoice-file-types";
import {
  invoicePhotoReviewLimit,
  invoicePhotoReviewSchema,
} from "@/shared/schemas/invoice-photo-review.schema";
import {
  BadRequestError,
  ConflictError,
  PayloadTooLargeError,
  UnsupportedMediaError,
} from "@/server/lib/errors";
import { canReadInvoice } from "./invoices.policy";
import { invoiceRepository } from "./invoices.repository";

export async function reviewInvoicePhoto(
  userId: string,
  workspaceId: string,
  request: Request,
) {
  canReadInvoice(
    await invoiceRepository.membership(userId, workspaceId),
    workspaceId,
  );
  const mimeType = request.headers.get("content-type");
  if (
    !mimeType ||
    !["image/jpeg", "image/png", "image/webp"].includes(mimeType)
  )
    throw new UnsupportedMediaError("Choose a JPEG, PNG, or WebP image");
  if (Number(request.headers.get("content-length")) > invoicePhotoReviewLimit)
    throw new PayloadTooLargeError(3);
  if (!request.body) throw new BadRequestError("Choose an invoice photo");

  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > invoicePhotoReviewLimit) throw new PayloadTooLargeError(3);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = Buffer.concat(chunks, size);
  if (!invoiceFileSignatureMatches(mimeType, bytes))
    throw new UnsupportedMediaError("The image does not match its file type");

  let facts: Record<string, unknown>;
  try {
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(45_000),
    ]);
    facts = preservePrintedMoney(
      await extractInvoiceOffline({
        bytes,
        mimeType,
        signal,
        deadlineAt: Date.now() + 45_000,
      }),
    );
  } catch {
    throw new ConflictError(
      "PHOTO_REVIEW_UNAVAILABLE",
      "Could not read this photo. Check the original and enter the invoice details manually.",
    );
  }

  function value(field: string) {
    if (
      facts.unresolvedFields instanceof Array &&
      facts.unresolvedFields.includes(field)
    )
      return null;
    const fact = facts[field];
    return fact && typeof fact === "object" && "value" in fact
      ? fact.value
      : null;
  }
  return invoicePhotoReviewSchema.parse({
    invoiceNumber:
      invoicePhotoReviewSchema.shape.invoiceNumber.safeParse(
        value("invoiceNumber"),
      ).data ?? null,
    amount:
      invoicePhotoReviewSchema.shape.amount.safeParse(
        String(value("total") ?? ""),
      ).data ?? null,
    currency:
      invoicePhotoReviewSchema.shape.currency.safeParse(value("currency"))
        .data ?? null,
    customerName:
      invoicePhotoReviewSchema.shape.customerName.safeParse(
        value("customerName"),
      ).data ?? null,
    issueDate:
      invoicePhotoReviewSchema.shape.issueDate.safeParse(value("invoiceDate"))
        .data ?? null,
    dueDate:
      invoicePhotoReviewSchema.shape.dueDate.safeParse(value("dueDate")).data ??
      null,
  });
}
