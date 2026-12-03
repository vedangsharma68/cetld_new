import "server-only";
import { INVOICE_MONEY_NUMBER_LIMIT } from "../../../../ai/invoice-ops.mjs";
import {
  exactMoneySchema,
  moneyString,
  moneyUnits,
} from "@/shared/schemas/exact-money";

// Two-decimal values stop having a unique Number representation at 2^46.
// When OCR has already returned a Number there, require the printed token.

const fieldLabels = {
  total: "grand total|invoice total|net total|net payable|total|bill amount",
  subtotal:
    "sub\\s*total|taxable subtotal|taxable amount|total taxable value|taxable value|taxable",
  tax: "(?:total )?(?:tax|gst|igst|cgst|sgst|utgst|vat)(?: amount| total)?",
  outstandingAmount:
    "(?:outstanding|balance)(?: amount| due)?|amount due|total due",
};
type MonetaryField = keyof typeof fieldLabels;
type Fact = { value: number | string | null; confidence: number };
type ExtractionWithMoney = Partial<Record<MonetaryField, Fact>> & {
  printedEvidence?: Partial<Record<MonetaryField, string>>;
  unresolvedFields?: string[];
  invoiceDetails?: { taxes?: { amount: number | null }[] };
  lineItems?: {
    value: { amount?: number | null; unitPrice?: number | null }[];
  };
};

export function printedDecimal(raw: string) {
  if (
    !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2}|,\d{2})?$/.test(
      raw,
    )
  )
    return null;
  try {
    return moneyString(
      moneyUnits(
        raw
          .replace(/,(\d{2})$/, ".$1")
          .replaceAll(",", "")
          .replace(/^0+(?=\d)/, ""),
      ),
    );
  } catch {
    return null;
  }
}

export function preservePrintedMoney(input: unknown) {
  if (!input || typeof input !== "object")
    throw new Error("Missing offline invoice extraction");
  const extracted = input as ExtractionWithMoney;
  const result = { ...extracted };
  const unresolved = new Set(extracted.unresolvedFields);
  for (const field of Object.keys(fieldLabels) as MonetaryField[]) {
    const fact = extracted[field];
    if (!fact || fact.value === null) continue;
    const label = fieldLabels[field];
    const row = new RegExp(
      `^\\s*(?:${label})(?:\\s*@?\\s*\\d{1,3}(?:[.,]\\d+)?\\s*%)?\\s*[:|]?\\s*(?:(?:[A-Z]{3}|Rs\\.?|₹|[$€£])\\s*)?([\\d,.]+)\\s*$`,
      "i",
    );
    const lines = (extracted.printedEvidence?.[field] ?? "").split("\n");
    const aggregateTax = lines.filter((line) =>
      /^\s*(?:total )?(?:tax|gst|vat)\b/i.test(line),
    );
    const evidence = (
      field === "tax" && aggregateTax.length ? aggregateTax : lines
    )
      .map((line) => row.exec(line)?.[1])
      .flatMap((token) => (token ? [printedDecimal(token)] : []));
    const exact = new Set(evidence);
    if (
      exact.size === 1 &&
      Number(evidence[0]) === Number(fact.value) &&
      evidence[0]
    ) {
      // Preserve the established JSON representation where it encodes the
      // same decimal. Keep a string whenever the parsed number lost a digit.
      const decimal = exactMoneySchema.safeParse(String(fact.value));
      if (
        (typeof fact.value === "number" &&
          fact.value >= INVOICE_MONEY_NUMBER_LIMIT) ||
        !decimal.success ||
        moneyUnits(decimal.data) !== moneyUnits(evidence[0])
      )
        result[field] = { ...fact, value: evidence[0] };
    } else if (
      evidence.length ||
      Number(fact.value) >= INVOICE_MONEY_NUMBER_LIMIT
    ) {
      unresolved.add(field);
      result[field] = { value: null, confidence: 0 };
    }
  }
  const items = extracted.lineItems;
  if (
    items?.value.some(
      ({ amount, unitPrice }) =>
        (amount ?? 0) >= INVOICE_MONEY_NUMBER_LIMIT ||
        (unitPrice ?? 0) >= INVOICE_MONEY_NUMBER_LIMIT,
    )
  ) {
    unresolved.add("lineItems");
    result.lineItems = {
      ...items,
      value: items.value.map((item) => ({
        ...item,
        amount:
          (item.amount ?? 0) >= INVOICE_MONEY_NUMBER_LIMIT ? null : item.amount,
        unitPrice:
          (item.unitPrice ?? 0) >= INVOICE_MONEY_NUMBER_LIMIT
            ? null
            : item.unitPrice,
      })),
    };
  }
  const details = extracted.invoiceDetails;
  if (
    details?.taxes?.some(
      ({ amount }) => (amount ?? 0) >= INVOICE_MONEY_NUMBER_LIMIT,
    )
  ) {
    unresolved.add("tax");
    result.invoiceDetails = { ...details, taxes: [] };
  }
  return { ...result, unresolvedFields: [...unresolved] };
}
