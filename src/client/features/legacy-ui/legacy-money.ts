import { moneyUnits } from "@/shared/schemas/exact-money";

export function legacyMoney(amount: string, currency: string) {
  return formatLegacyMoney(moneyUnits(amount), currency);
}

// Overview totals span the entire ledger and can exceed the input limit for
// one invoice. The overview API returns a non-negative decimal string.
export function legacyAggregateMoney(amount: string, currency: string) {
  const [whole, fraction = ""] = amount.split(".");
  return formatLegacyMoney(
    BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0")),
    currency,
  );
}

function formatLegacyMoney(units: bigint, currency: string) {
  const fraction = String(units % 100n).padStart(2, "0");
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: units % 100n ? 2 : 0,
    maximumFractionDigits: 2,
  })
    .formatToParts(units / 100n)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
}
