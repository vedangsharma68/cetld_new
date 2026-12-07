export const OFFLINE_SUPPLIER_REPLY: string;
export const OFFLINE_REVIEW_LIST_LABEL: string;
export const OFFLINE_EDIT_PROMPTS: Readonly<
  Record<"edit_customer" | "edit_date" | "edit_amount", string>
>;
export function isOfflineReviewListBody(body: string): boolean;
export function offlineReviewTextFallback(body: string): string;
