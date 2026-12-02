export type OfflineInvoiceReview = {
  type: "invoice_review_draft";
  sourceMessageId: string;
  stage: "incomplete" | "proposal" | "canceled";
  invoice: { direction: "uncertain" | "receivable" };
};

export const OFFLINE_CANCEL_REPLY: RegExp;
export const OFFLINE_SUPPLIER_REPLY_INPUT: RegExp;
export function offlineDirectionEvidence(message: string): boolean;
export function offlineReviewDraft(
  extracted: unknown,
  sourceMessageId: string,
): OfflineInvoiceReview;
export function offlineReviewClarification(
  action: unknown,
  options?: { maxLength?: number },
): string;
export function correctOfflineReview(
  action: OfflineInvoiceReview,
  message: string,
  options: {
    parseCorrection: (
      message: string,
    ) => { changes: Record<string, unknown> } | null;
    messageId: string;
  },
): OfflineInvoiceReview | null;
