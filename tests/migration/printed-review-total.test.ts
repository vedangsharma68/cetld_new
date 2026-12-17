import { expect, it } from "vitest";
import { printedReviewTotal } from "@/server/modules/invoices/printed-review-total";

it("picks the explicitly printed final total over table totals or the balance due", () => {
  expect(
    printedReviewTotal("Total 10,000\nBalance Due 700\nGrand Total 11,800.00"),
  ).toBe("11800.00");
});

it("keeps printed money exact and rejects inconsistent or unreadable final rows", () => {
  expect(
    printedReviewTotal("Invoice total: INR 9,007,199,254,740,993.01"),
  ).toBe("9007199254740993.01");
  expect(
    printedReviewTotal("Grand Total 100.00\nInvoice total 200.00"),
  ).toBeNull();
  expect(printedReviewTotal("Total 100.00\nGrand Total ???")).toBeNull();
  expect(
    printedReviewTotal("Grand total (in words) one hundred\nTotal 100.00"),
  ).toBeUndefined();
});
