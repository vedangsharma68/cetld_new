import "server-only";
import { printedDecimal } from "../workers/printed-money";

const finalLabel =
  /^\s*(?:grand total|invoice total|net total|net payable)\b\s*[:|]?\s*/i;
const amountToken =
  /^(?:(?:INR|Rs\.?|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|[₹$€£])\s*)?([\d,.]+)(?:\s*(?:INR|Rs\.?|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|[₹$€£]))?$/i;

// A ruled table can have a line-item Total above the invoice's Grand Total.
// Only a valid, unambiguous explicitly final row may override the generic total.
export function printedReviewTotal(text: string): string | null | undefined {
  const amounts = new Set<string | null>();
  for (const line of text.split("\n")) {
    const label = finalLabel.exec(line);
    if (!label) continue;
    const remainder = line.slice(label[0].length).trim();
    if (/^\(?\s*in words\b/i.test(remainder)) continue;
    const token = amountToken.exec(remainder)?.[1];
    amounts.add(token ? printedDecimal(token) : null);
  }
  if (amounts.size === 0) return undefined;
  if (amounts.size !== 1) return null;
  return [...amounts][0];
}
