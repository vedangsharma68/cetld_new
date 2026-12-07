import "server-only";
import { INVOICE_MONEY_NUMBER_LIMIT } from "../../../../ai/invoice-ops.mjs";
import {
  offlineReviewClarification,
  type OfflineInvoiceReview,
} from "../../../../ai/offline-invoice-review.mjs";
import {
  createOwnerActionButtons,
  verifyOwnerActionButton,
} from "../../../../automation/whatsapp/owner-action-buttons.mjs";
import {
  isOfflineReviewListBody,
  offlineReviewTextFallback,
} from "../../../../automation/whatsapp/public-reply-copy.mjs";
import { isSupportedCurrency } from "../../../../currency-contract.mjs";

import { printedDecimal } from "./printed-money";
import { moneyUnits } from "@/shared/schemas/exact-money";

export const reviewLifetimeMs = 10 * 60 * 1000;
type ReviewRef = {
  id: string;
  workspaceId: string;
  phone: string;
  expiresAt: Date;
  draft: OfflineInvoiceReview;
  secret?: string;
};
function buttonScope(ref: ReviewRef) {
  if (!ref.secret || ref.secret.length < 32) return null;
  return {
    scope: { workspaceId: ref.workspaceId, phone: ref.phone },
    action: {
      id: ref.id,
      version: 1,
      action: ref.draft,
      expiresAt: ref.expiresAt.toISOString(),
    },
    env: { WHATSAPP_APP_SECRET: ref.secret },
  };
}

const fullReview = (draft: OfflineInvoiceReview) =>
  offlineReviewClarification(draft, {
    buttonsAvailable: true,
    maxLength: Infinity,
  });

export function renderFixtureReview(ref: ReviewRef) {
  const full = fullReview(ref.draft);
  const scope = buttonScope(ref);
  const replyButtons =
    scope && full.length <= 1024 && isOfflineReviewListBody(full)
      ? createOwnerActionButtons(scope)
      : [];
  const replyText = replyButtons.length
    ? full
    : offlineReviewClarification(ref.draft);
  return { replyText, replyButtons };
}

export function fixtureButtonDecision(ref: ReviewRef, id: string) {
  const scope = buttonScope(ref);
  return scope ? verifyOwnerActionButton({ ...scope, id }).decision : null;
}

export function visibleFixtureReview(
  draft: OfflineInvoiceReview,
  replyText: string | null,
) {
  const full = fullReview(draft);
  return replyText === full || replyText === offlineReviewTextFallback(full);
}

// Reuse the shared review validator and provenance accounting after parsing a
// closed set of fixture edits. A comma is accepted only as valid grouping.
function decimalAmount(raw: string) {
  if (
    !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(
      raw,
    )
  )
    return null;
  const decimal = printedDecimal(raw);
  if (decimal === null || decimal === "0.00") return null;
  const amount = Number(decimal);
  return amount < INVOICE_MONEY_NUMBER_LIMIT &&
    moneyUnits(String(amount)) === moneyUnits(decimal)
    ? amount
    : decimal;
}

export function isFixtureCorrection(text: string) {
  return /^(?:set|change) (?:the )?(?:customer|invoice date|due date|total|amount)\b/i.test(
    text,
  );
}

export function parseFixtureCorrection(text: string) {
  const name = /^(?:set|change) (?:the )?customer to ([^\r\n]{1,255})$/i.exec(
    text,
  );
  if (name) return { changes: { clientName: name[1].trim() } };
  const date =
    /^(?:set|change) (?:the )?(invoice|due) date to (\d{4}-\d{2}-\d{2})$/i.exec(
      text,
    );
  if (date) {
    const instant = new Date(date[2]);
    if (
      date[2].startsWith("0000-") ||
      Number.isNaN(instant.getTime()) ||
      !instant.toISOString().startsWith(`${date[2]}T`)
    )
      return null;
    return {
      changes: {
        [date[1].toLowerCase() === "due" ? "dueDate" : "invoiceDate"]: date[2],
      },
    };
  }
  const money =
    /^(?:set|change) (?:the )?(?:total|amount) to ([\d,.]{1,32}) ([a-z]{3})$/i.exec(
      text,
    );
  if (!money || !isSupportedCurrency(money[2])) return null;
  const total = decimalAmount(money[1]);
  return total === null
    ? null
    : { changes: { total, currency: money[2].toUpperCase() } };
}
