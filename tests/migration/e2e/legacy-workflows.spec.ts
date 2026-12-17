import { expect, test } from "@playwright/test";
import { signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";

const primary = "22222222-2222-4222-8222-222222222222";
const secondary = "77777777-7777-4777-8777-777777777777";
const foreign = "44444444-4444-4444-8444-444444444444";

test("legacy Activity and Assistant photo review keep the selected business", async ({
  page,
}) => {
  await signInFixture(page);
  const fixture = await page.request.post("/api/v1/invoices", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      workspaceId: primary,
      invoiceNumber: "SYNTHETIC-ACTIVITY-PORT",
      currency: "INR",
      amount: "7.43",
      customerId: null,
    },
  });
  expect(fixture.status()).toBe(201);
  await page.goto("/app");
  const business = page.getByRole("combobox", {
    name: "Business",
    exact: true,
  });
  const activity = page.getByRole("region", { name: "Activity", exact: true });
  await business.selectOption(primary);
  await expect(
    activity.getByText(/Invoice added · SYNTHETIC-ACTIVITY-PORT/),
  ).toBeVisible();
  await page.screenshot({
    path: evidencePath("next-overview-activity-desktop.png"),
  });
  await activity.screenshot({
    path: evidencePath("next-activity-panel.png"),
    animations: "disabled",
    style: ".assistant-fab { visibility: hidden }",
  });
  await business.selectOption(secondary);
  await expect(
    activity.getByText(/Invoice added · SYNTHETIC-REMINDER/),
  ).toBeVisible();
  await expect(activity.getByText(/SYNTHETIC-ACTIVITY-PORT/)).toHaveCount(0);
  await business.selectOption(primary);
  await expect(activity.getByText(/SYNTHETIC-ACTIVITY-PORT/)).toBeVisible();

  await page.getByRole("link", { name: "Open Assistant", exact: true }).click();
  await expect(page).toHaveURL(`/assistant?workspaceId=${primary}`);
  await expect(
    page.getByRole("heading", { name: "Cetld Assistant" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeDisabled();
  const message = page.getByRole("textbox", { name: "Ask Cetld Assistant" });
  await message.fill("Which invoices are most overdue?");
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeDisabled();
  await message.clear();
  await page.screenshot({ path: evidencePath("next-assistant-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator(".assistant-head")).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: evidencePath("next-assistant-mobile.png"),
    animations: "disabled",
    style: ".app-footer { visibility: hidden }",
  });
  await page.getByRole("link", { name: "Review an invoice photo" }).click();
  await expect(page).toHaveURL(`/invoices?workspaceId=${primary}#new-invoice`);
  await expect(
    page.getByRole("button", { name: /Choose an invoice file/ }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Business" })).toHaveValue(
    primary,
  );
});

test("legacy Payments, Connections return and business setup routes remain safe", async ({
  page,
}) => {
  await signInFixture(page);
  const providerRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      /\/api\/(?:accounting|integrations|tally-import|ai|whatsapp)(?:\/|$)/.test(
        url.pathname,
      )
    ) {
      providerRequests.push(url.pathname);
    }
  });
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Payments", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Payment history" }),
  ).toBeVisible();
  await page.screenshot({
    path: evidencePath("next-payments-desktop.png"),
    style: ".app-footer { visibility: hidden }",
  });
  await page.getByRole("link", { name: "Find an invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\?workspaceId=/);

  await page.goto("/app/?page=connections");
  await expect(page).toHaveURL("/connections");
  await expect(
    page.getByRole("heading", { name: "Connections", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect Zoho Books" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Connect QuickBooks" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Import from Tally" }),
  ).toBeDisabled();
  await page.screenshot({
    path: evidencePath("next-connections-desktop.png"),
    style: ".app-footer { visibility: hidden }",
  });

  await page.goto("/onboarding");
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(primary);
  await expect(
    page.getByRole("heading", { name: "Ready. Set. Cetld." }),
  ).toBeVisible();
  await page.screenshot({
    path: evidencePath("next-onboarding-desktop.png"),
    style: ".app-footer { visibility: hidden }",
  });
  await page.getByRole("link", { name: "Review conversation" }).click();
  await expect(page).toHaveURL(`/conversations?workspaceId=${primary}`);
  await expect(
    page.getByRole("combobox", { name: "Business", exact: true }),
  ).toHaveValue(primary);
  await expect(
    page.getByText("Synthetic invoice review request"),
  ).toBeVisible();
  await page.goto(`/conversations?workspaceId=${foreign}`);
  await expect(page.getByText("This business is unavailable.")).toBeVisible();
  await expect(page.getByText("Synthetic foreign conversation")).toHaveCount(0);
  expect(providerRequests).toEqual([]);
});
