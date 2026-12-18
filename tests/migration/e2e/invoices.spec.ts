import { fixtureSession, signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { invoiceOverviewSchema } from "../../../src/shared/schemas/invoice-overview.schema";

const primaryWorkspace = "f1000000-0000-4000-8000-000000000002";
const selectedWorkspace = "f1000000-0000-4000-8000-000000000003";
const foreignWorkspace = "44444444-4444-4444-8444-444444444444";

test("overview creates an exact draft in the selected business and protects other businesses", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await signInFixture(page, "user_fixture_invoice_overview");
  const overview = (id: string) =>
    page.request.get("/api/v1/invoices/overview?workspaceId=" + id);
  const readRupees = async (workspaceId: string) => {
    const response = await overview(workspaceId);
    expect(response.status()).toBe(200);
    const data = invoiceOverviewSchema.parse((await response.json()).data);
    return {
      ...data.currencies.find(({ currency }) => currency === "INR")!,
      openBalanceCount: data.openBalanceCount,
    };
  };
  const cents = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole + fraction.padEnd(2, "0"));
  };
  const [before, primaryBefore] = await Promise.all([
    readRupees(selectedWorkspace),
    readRupees(primaryWorkspace),
  ]);
  const staleListReady = Promise.withResolvers<void>();
  const releaseStaleList = Promise.withResolvers<void>();
  const isLedgerList = (url: URL) =>
    url.pathname === "/api/v1/invoices" &&
    url.searchParams.get("workspaceId") === selectedWorkspace &&
    !url.searchParams.has("upcoming");
  await page.route(
    isLedgerList,
    async (route) => {
      const stale = await route.fetch();
      staleListReady.resolve();
      await releaseStaleList.promise;
      await route.fulfill({ response: stale });
    },
    { times: 1 },
  );
  await page.goto("/app");
  const business = page.getByRole("combobox", {
    name: "Business",
    exact: true,
  });
  await expect(business).toHaveValue(primaryWorkspace);
  await business.selectOption(selectedWorkspace);
  await expect(
    page.getByRole("heading", { name: "Collections Pulse" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "New invoice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New invoice" });
  await expect(dialog).toBeVisible();
  await staleListReady.promise;
  await page.getByLabel("Invoice number", { exact: true }).fill("DEMO-0001");
  await page.getByLabel("Amount", { exact: true }).fill("9007199254740993.01");
  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/invoices" &&
      response.request().method() === "POST",
  );
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      isLedgerList(new URL(response.url())),
  );
  let response;
  try {
    await page
      .getByRole("button", { name: "Add invoice", exact: true })
      .click();
    response = await created;
    expect(response.status()).toBe(201);
    // The stale response is still held. The save must start a new list read.
    expect((await refreshed).status()).toBe(200);
  } finally {
    releaseStaleList.resolve();
  }
  const saved = (await response.json()).data;
  expect(saved).toMatchObject({
    workspaceId: selectedWorkspace,
    amount: "9007199254740993.01",
    currency: "INR",
    financialStatus: "draft",
  });
  await expect(dialog).toBeHidden();
  await expect(business).toHaveValue(selectedWorkspace);
  await expect(page.getByText("DEMO-0001", { exact: true })).toBeVisible();
  await page.reload();
  await expect(business).toHaveValue(selectedWorkspace);
  const invoice = page.getByRole("row").filter({ hasText: "DEMO-0001" });
  await expect(
    invoice.getByText("INR 9007199254740993.01", { exact: false }),
  ).toBeVisible();
  const ledgerSearch = page.getByRole("textbox", { name: "Search invoices" });
  const ledgerStatus = page.getByLabel("Filter invoice status");
  const baseline = page.getByText("INVOICE-TEST-BASELINE", { exact: true });
  await expect(baseline).toBeVisible();
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      isLedgerList(url) &&
      url.searchParams.get("search") === "DEMO-0001"
    );
  });
  await ledgerSearch.fill("DEMO-0001");
  expect((await searched).status()).toBe(200);
  await expect(baseline).toHaveCount(0);
  await ledgerStatus.selectOption("paid");
  await expect(
    page.getByRole("heading", { name: "No matching invoices" }),
  ).toBeVisible();
  await ledgerStatus.selectOption("all");
  await expect(invoice).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv).toContain('"DEMO-0001"');
  expect(csv).toContain('"9007199254740993.01"');
  expect(csv).not.toContain("INVOICE-TEST-BASELINE");
  await page.screenshot({
    path: evidencePath("prototype-invoice-desktop.png"),
    fullPage: true,
  });
  const after = await readRupees(selectedWorkspace);
  expect(cents(after.drafts) - cents(before.drafts)).toBe(900719925474099301n);
  expect(after.outstanding).toBe(before.outstanding);
  expect(after.openBalanceCount).toBe(before.openBalanceCount + 1);
  const primaryAfter = await readRupees(primaryWorkspace);
  expect(cents(primaryAfter.drafts)).toBe(cents(primaryBefore.drafts));
  expect(primaryAfter.openBalanceCount).toBe(primaryBefore.openBalanceCount);
  expect(cents(primaryAfter.outstanding)).toBe(
    cents(primaryBefore.outstanding),
  );
  expect((await overview(foreignWorkspace)).status()).toBe(404);
  const foreign = await page.request.get(
    "/api/v1/invoices?workspaceId=" + foreignWorkspace,
  );
  expect(foreign.status()).toBe(404);
  await page.setViewportSize({ width: 390, height: 900 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: evidencePath("prototype-invoice-mobile.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: "DEMO-0001", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "DEMO-0001", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("article")
      .getByText("INR 9007199254740993.01", { exact: true }),
  ).toHaveCount(2);
  await expect(
    page.getByRole("region", { name: "Original attachment" }),
  ).toContainText("No original attachment has been uploaded.");
  await page.screenshot({
    path: evidencePath("invoice-detail-mobile.png"),
    fullPage: true,
  });
  const foreignDetail = await request.get(`/api/v1/invoices/${saved.id}`, {
    headers: {
      authorization: "Bearer " + fixtureSession("user_fixture_foreign").token,
    },
  });
  expect(foreignDetail.status()).toBe(404);
  await page.getByRole("link", { name: "Invoice ledger", exact: true }).click();
  await expect(business).toHaveValue(selectedWorkspace);

  await page.goto("/app");
  await business.selectOption(selectedWorkspace);
  await expect(
    page
      .getByRole("region", { name: "Collections Pulse" })
      .getByText(/₹18,01,43,98,50,94,81,986\.01 in unissued drafts/),
  ).toBeVisible();

  await page.goto("/invoices?workspaceId=" + foreignWorkspace);
  await expect(page.getByText("This business is unavailable.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add invoice", exact: true }),
  ).toHaveCount(0);
});
