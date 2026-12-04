import { signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";
import { test, expect } from "@playwright/test";
import { invoiceOverviewSchema } from "../../../src/shared/schemas/invoice-overview.schema";

test("invoice metadata UI and cross-business API privacy", async ({ page }) => {
  await signInFixture(page);
  const overview = (id: string) =>
    page.request.get("/api/v1/invoices/overview?workspaceId=" + id);
  const readRupees = async () => {
    const response = await overview("22222222-2222-4222-8222-222222222222");
    expect(response.status()).toBe(200);
    return invoiceOverviewSchema
      .parse((await response.json()).data)
      .currencies.find(({ currency }) => currency === "INR")!;
  };
  const cents = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole + fraction.padEnd(2, "0"));
  };
  const before = await readRupees();
  await page.goto("/app");
  await expect(
    page.getByRole("heading", { name: "Collections Pulse" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "New invoice", exact: true }).click();
  await page.getByLabel("Invoice number", { exact: true }).fill("DEMO-0001");
  await page.getByLabel("Amount", { exact: true }).fill("9007199254740993.01");
  await page.getByRole("button", { name: "Add invoice", exact: true }).click();
  await expect(page.getByText("DEMO-0001", { exact: true })).toBeVisible();
  await page.reload();
  const invoice = page.getByRole("row").filter({ hasText: "DEMO-0001" });
  await expect(
    invoice.getByText("INR 9007199254740993.01", { exact: false }),
  ).toBeVisible();
  await page.screenshot({
    path: evidencePath("prototype-invoice-desktop.png"),
    fullPage: true,
  });
  const after = await readRupees();
  expect(cents(after.drafts) - cents(before.drafts)).toBe(900719925474099301n);
  expect(after.outstanding).toBe(before.outstanding);
  expect(
    (await overview("44444444-4444-4444-8444-444444444444")).status(),
  ).toBe(404);
  const response = await page.request.get(
    "/api/v1/invoices?workspaceId=44444444-4444-4444-8444-444444444444",
  );
  expect(response.status()).toBe(404);
  await page.setViewportSize({ width: 390, height: 900 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: evidencePath("prototype-invoice-mobile.png"),
    fullPage: true,
  });
});
