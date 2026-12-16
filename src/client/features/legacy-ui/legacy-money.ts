import { moneyUnits } from "@/shared/schemas/exact-money";

export function legacyMoney(amount: string, currency: string) {
  const units = moneyUnits(amount);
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
