import type { OfflineInvoiceReview } from "../../ai/offline-invoice-review.mjs";

export type OwnerReviewButton = { id: string; title: string };
export function isOfflineReviewChoiceList(choices: unknown): boolean;
type OwnerReviewRef = {
  scope: { workspaceId: string; phone: string };
  action: {
    id: string;
    version: number;
    action: OfflineInvoiceReview;
    expiresAt: string;
  };
  env: { WHATSAPP_APP_SECRET: string };
};
export function createOwnerActionButtons(
  input: OwnerReviewRef,
): OwnerReviewButton[];
export function verifyOwnerActionButton(
  input: OwnerReviewRef & { id: string },
):
  | { valid: false; decision: null }
  | {
      valid: true;
      decision:
        | "confirm"
        | "cancel"
        | "issued_by_me"
        | "received_from_supplier"
        | "edit_customer"
        | "edit_date"
        | "edit_amount";
    };
