import { moneyString, moneyUnits } from "@/shared/schemas/exact-money";

export function invoiceBalance(row: { amount: string; amountPaid: string }) {
  const remaining = moneyUnits(row.amount) - moneyUnits(row.amountPaid);
  return moneyString(remaining > 0n ? remaining : 0n);
}
