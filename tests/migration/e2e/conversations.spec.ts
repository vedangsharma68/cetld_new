import { expect, test } from "@playwright/test";
import { fixtureSession, signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";

test("owner reads scoped WhatsApp history and can distinguish uncertain delivery", async ({
  page,
}) => {
  await signInFixture(page);
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  const primary = "22222222-2222-4222-8222-222222222222";
  const foreign = "44444444-4444-4444-8444-444444444444";
  const history = page.getByRole("region", {
    name: "WhatsApp message history",
  });
  await expect(
    history.or(
      page.getByText(
        "No WhatsApp messages have been recorded for this business yet.",
      ),
    ),
  ).toBeVisible();
  const business = page.getByRole("combobox", {
    name: "Business",
    exact: true,
  });
  await business.selectOption(primary);
  await expect(business).toHaveValue(primary);
  await expect(
    history.getByText("Synthetic invoice review request"),
  ).toBeVisible();
  await expect(
    history.getByText("Synthetic reply awaiting delivery evidence"),
  ).toBeVisible();
  await expect(
    history.getByText(/Delivery uncertain · may still arrive/),
  ).toBeVisible();

  const list = (workspaceId: string) =>
    page.request.get("/api/v1/conversations?workspaceId=" + workspaceId);
  const own = await list(primary);
  expect(own.status()).toBe(200);
  const response = await own.text();
  expect(response).not.toMatch(
    /private fixture value|provider_only|Synthetic foreign conversation/,
  );
  expect((await list(foreign)).status()).toBe(404);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: evidencePath("whatsapp-conversations-mobile.png"),
  });
});

test("owner pauses queued reminders while retaining an uncertain receipt", async ({
  page,
  request,
}) => {
  const workspace = "77777777-7777-4777-8777-777777777777";
  const target =
    "/api/v1/invoices/b5100000-0000-4000-8000-000000000002/pause-reminders";
  const foreign = await request.post(target, {
    headers: {
      origin: "http://localhost:3107",
      authorization: "Bearer " + fixtureSession("user_fixture_foreign").token,
    },
  });
  expect(foreign.status()).toBe(404);

  await signInFixture(page);
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  const history = page.getByRole("region", {
    name: "WhatsApp message history",
  });
  await expect(
    history.or(
      page.getByText(
        "No WhatsApp messages have been recorded for this business yet.",
      ),
    ),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(workspace);
  const upcoming = history
    .getByRole("listitem")
    .filter({ hasText: "Synthetic approved reminder" });
  const queued = history
    .getByRole("listitem")
    .filter({ hasText: "Synthetic queued reminder" });
  const uncertain = history
    .getByRole("listitem")
    .filter({ hasText: "Synthetic reminder with an uncertain receipt" });
  await expect(upcoming).toContainText("Approved · awaiting queue");
  await expect(queued).toContainText("Queued");
  await queued
    .getByRole("button", { name: "Pause reminders", exact: true })
    .click();
  await expect(
    page.getByText(
      "Future reminders are paused. A reminder already in progress may still arrive.",
    ),
  ).toBeVisible();
  await expect(upcoming).toContainText("Blocked");
  await expect(queued).toContainText("Blocked");
  await expect(uncertain).toContainText(
    "Delivery uncertain · may still arrive",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: evidencePath("whatsapp-reminders-paused-mobile.png"),
    fullPage: true,
  });
});
