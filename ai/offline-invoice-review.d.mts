export type OfflineInvoiceReview = {
  type: "invoice_review_draft";
  extractionRoute: "offline";
  sourceMessageId: string;
  stage: "incomplete" | "proposal" | "canceled" | "saved";
  invoice: Record<string, unknown> & { direction: "uncertain" | "receivable" };
  exactMoney?: boolean;
  printedEvidence?: Record<string, { value: unknown }>;
  ownerProvidedFacts?: Record<string, unknown>;
  fixtureDocument?: {
    mediaId: string;
    mimeType: string;
    size: number;
    sha256: string;
    originalFileName: string | null;
  };
};

export const OFFLINE_CANCEL_REPLY: RegExp;
export const OFFLINE_CONFIRMATION_REPLY: RegExp;
export const OFFLINE_SUPPLIER_REPLY_INPUT: RegExp;
export function offlineDirectionEvidence(message: string): boolean;
export function resolveOfflineReview(
  action: OfflineInvoiceReview,
): OfflineInvoiceReview;
export function offlineReviewDraft(
  extracted: unknown,
  sourceMessageId: string,
  options?: { exactMoney?: boolean },
): OfflineInvoiceReview;
export function offlineReviewClarification(
  action: unknown,
  options?: { maxLength?: number; buttonsAvailable?: boolean },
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
