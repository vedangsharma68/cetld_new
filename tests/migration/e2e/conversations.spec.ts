import { expect, test } from "@playwright/test";
import { signInFixture } from "./clerk-session";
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
