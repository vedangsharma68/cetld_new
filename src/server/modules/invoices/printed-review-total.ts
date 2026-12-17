import "server-only";
import { printedDecimal } from "../workers/printed-money";

const finalLabel =
  /^\s*(grand total|invoice total|net total|net payable|total)\b\s*[:|]?\s*/i;
const amountToken =
  /^(?:(US\$|INR|Rs\.?|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|[₹$€£])\s*)?([\d,.]+)(?:\s*(INR|Rs\.?|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|[₹$€£]))?$/i;

export function printedReviewAmount(text: string) {
  const finals = new Set<string | null>();
  const totals = new Set<string | null>();
  const units = new Set<string>();
  for (const line of text.split("\n")) {
    const label = finalLabel.exec(line);
    if (!label) continue;
    const remainder = line.slice(label[0].length).trim();
    if (/^(?:amount\b|tax\b|due\b|paid\b|\(?\s*in words\b)/i.test(remainder))
      continue;
    const match = amountToken.exec(remainder);
    const amount = match ? printedDecimal(match[2]) : null;
    // Plain table totals cannot displace an explicitly labelled final total.
    (/^total$/i.test(label[1]) ? totals : finals).add(amount);
    if (amount && match) {
      for (const token of [match[1], match[3]]) {
        if (token) units.add(token.toUpperCase());
      }
    }
  }
  const amounts = finals.size ? finals : totals;
  const amount =
    amounts.size === 1 ? [...amounts][0] : amounts.size ? null : undefined;
  // A dollar sign alone can mean several currencies. Use it as USD evidence
  // only when the issuer header has a U.S. state and ZIP, or US$ is explicit.
  const issuerHeader =
    text.split(/^\s*(?:bill(?:ed)? to|sold to|customer)\s*:/im, 1)[0] ?? "";
  const usAddress =
    /,\s+(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+\d{5}(?:-\d{4})?(?=\s|$)/m.test(
      issuerHeader,
    );
  const usd =
    Boolean(amount) &&
    units.size > 0 &&
    [...units].every((unit) => ["$", "US$", "USD"].includes(unit)) &&
    (units.has("US$") || units.has("USD") || usAddress);
  return { amount, currency: usd ? ("USD" as const) : null };
}

export function printedReviewTotal(text: string) {
  return printedReviewAmount(text).amount;
}
