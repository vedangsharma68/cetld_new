import { expect, it } from "vitest";
import { printedReviewDates } from "@/server/modules/invoices/printed-review-dates";
import {
  printedReviewAmount,
  printedReviewTotal,
} from "@/server/modules/invoices/printed-review-total";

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
    printedReviewTotal("Grand total (in words) one hundred"),
  ).toBeUndefined();
});

it("reads dollar amounts while requiring issuer evidence for USD", () => {
  expect(printedReviewAmount("Toronto, ON M5V 1A1\nTotal $907.50")).toEqual({
    amount: "907.50",
    currency: null,
  });
  expect(
    printedReviewAmount("New York, NY 10101\nBill to: Example\nTotal $907.50"),
  ).toEqual({ amount: "907.50", currency: "USD" });
  expect(
    printedReviewAmount(
      "Toronto, ON M5V 1A1\nBill to: Example\nNew York, NY 10101\nTotal $907.50",
    ),
  ).toEqual({ amount: "907.50", currency: null });
  expect(printedReviewTotal("Total $907.50\nTotal $900.00")).toBeNull();
});
it("reads month-first issue and wrapped payment due dates from labelled columns", () => {
  const actual = printedReviewDates(
    "Invoice #0043   Date Issued   May 15, 2022\nPayment accepted within 30 days   Payment   June 15, 2022\nLate charge may apply   Due:",
  );
  expect([...actual.issueDates]).toEqual(["2022-05-15"]);
  expect([...actual.dueDates]).toEqual(["2022-06-15"]);
  expect(
    printedReviewDates("Date Issued: February 30, 2022\nPaid June 15, 2022")
      .issueDates.size,
  ).toBe(0);
});
