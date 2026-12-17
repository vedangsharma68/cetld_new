import { fixtureSession, signInFixture } from "./clerk-session";
import { test, expect } from "@playwright/test";
import { evidencePath } from "./evidence";
const primary = "22222222-2222-4222-8222-222222222222";
const secondary = "77777777-7777-4777-8777-777777777777";
test("edits business settings and keeps settings scoped to the selected workspace", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 908 });
  await signInFixture(page);
  await expect(page).toHaveURL(/customers/);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Business records", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Business settings" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Preferences", exact: true })
    .click();
  await expect(page).toHaveURL(/\/settings#preferences$/);
  const workspaces = Promise.withResolvers<void>();
  const delayWorkspaces = async (route: import("@playwright/test").Route) => {
    await workspaces.promise;
    await route.continue();
  };
  await page.route("**/api/v1/workspaces", delayWorkspaces);
  try {
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Preferences", exact: true }),
    ).toBeAttached();
  } finally {
    workspaces.resolve();
  }
  await expect(page.getByLabel("Business name", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Preferences", exact: true }),
  ).toBeInViewport();
  await page.unroute("**/api/v1/workspaces", delayWorkspaces);
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Profile", exact: true })
    .click();
  await expect(page).toHaveURL(/\/settings#profile$/);
  const business = page.getByLabel("Business", { exact: true });
  await business.selectOption(primary);
  await expect(page.getByLabel("Business name", { exact: true })).toHaveValue(
    "Synthetic Business",
  );
  await page.getByLabel("Your full name").fill("   ");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(page.locator('[aria-invalid="true"]')).toHaveCount(1);
  await page.getByLabel("Your full name").fill("Profile browser exact");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(page.getByLabel("Your full name")).toHaveValue(
    "Profile browser exact",
  );
  await expect(page.getByRole("status")).toHaveText("Profile saved.");
  await page.reload();
  await expect(page.getByLabel("Your full name")).toHaveValue(
    "Profile browser exact",
  );
  await business.selectOption(secondary);
  await page
    .getByLabel("Business name", { exact: true })
    .fill("Synthetic Secondary Updated");
  await page
    .getByLabel("Default currency", { exact: true })
    .selectOption("CHF");
  const timezone = page.getByLabel("Default timezone", { exact: true });
  await timezone.fill("Fake/Timezone");
  const save = page.getByRole("button", { name: "Save business settings" });
  await save.click();
  await expect(timezone).toHaveAttribute("aria-invalid", "true");
  await timezone.fill("Europe/Zurich");
  await save.click();
  await expect(
    page.getByText("Business settings saved.", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await business.selectOption(secondary);
  await expect(page.getByLabel("Business name", { exact: true })).toHaveValue(
    "Synthetic Secondary Updated",
  );
  await expect(
    page.getByLabel("Default currency", { exact: true }),
  ).toHaveValue("CHF");
  await expect(timezone).toHaveValue("Europe/Zurich");
  const foreignUpdate = await request.patch("/api/v1/settings", {
    headers: {
      origin: "http://localhost:3107",
      authorization: "Bearer " + fixtureSession("user_fixture_foreign").token,
    },
    data: {
      workspaceId: primary,
      businessName: "Foreign test edit",
      defaultCurrency: "USD",
      defaultTimezone: "UTC",
    },
  });
  expect(foreignUpdate.status()).toBe(404);
  expect(foreignUpdate.headers()["x-request-id"]).toBeTruthy();
  await page.screenshot({
    path: evidencePath("business-settings-edit-mobile.png"),
    fullPage: true,
  });
  await business.selectOption(primary);
  await expect(page.getByLabel("Business name", { exact: true })).toHaveValue(
    "Synthetic Business",
  );
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Business records", exact: true })
    .click();
  await expect(page).toHaveURL(/\/settings#business-records$/);
  const records = page.getByRole("region", {
    name: "Business records",
    exact: true,
  });
  await expect(
    records.getByText("Synthetic supplier", { exact: true }),
  ).toBeVisible();
  await expect(records.getByText("0011", { exact: true })).toBeVisible();
  await expect(
    records.getByText("Deleted synthetic supplier", { exact: true }),
  ).toHaveCount(0);
  await expect(
    records.getByRole("button", { name: "Load more records", exact: true }),
  ).toBeVisible();
  await records
    .getByRole("button", { name: "Load more records", exact: true })
    .click();
  await expect(
    records.getByText("Showing all matching records.", { exact: false }),
  ).toBeVisible();
  await records.getByLabel("Include deleted history").check();
  await expect(
    records.getByText("Deleted synthetic supplier", { exact: true }),
  ).toBeVisible();
  const paged = await page.request.get(
    "/api/v1/business-records?workspaceId=22222222-2222-4222-8222-222222222222&includeDeleted=true&limit=1",
  );
  const first = (await paged.json()).data;
  expect(first.records).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const final = await page.request.get(
    "/api/v1/business-records?workspaceId=22222222-2222-4222-8222-222222222222&includeDeleted=true&limit=1&after=" +
      first.nextCursor,
  );
  const second = (await final.json()).data;
  expect(second.records).toHaveLength(1);
  expect(second.records[0].id).not.toBe(first.records[0].id);
  expect(second.nextCursor).toBeTruthy();
  const response = await page.request.get(
    "/api/v1/settings?workspaceId=99999999-9999-4999-8999-999999999999",
  );
  expect(response.status()).toBe(404);
  const text = await response.text();
  expect(text).not.toMatch(/ownerBot|whatsappOwner|attested|password/i);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: evidencePath("cetld-settings-mobile.png"),
    fullPage: true,
  });
  await page.goto("/business-records");
  await expect(page).toHaveURL(/\/settings#business-records$/);
  await expect(
    records.getByRole("heading", { name: "Business records" }),
  ).toBeInViewport();
});

test("settings and the invoice dialog stay aligned in desktop dark mode", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInFixture(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await expect(page.locator(".legacy-ui")).toHaveClass(/dark/);
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(
    nav.getByRole("link", { name: "Profile", exact: true }),
  ).toHaveCSS("display", "flex");
  await expect(
    nav.getByRole("link", { name: "Profile", exact: true }),
  ).toHaveCSS("align-items", "center");
  await nav.getByRole("link", { name: "Follow-up", exact: true }).click();
  const followUp = page.getByRole("region", {
    name: "Follow-up preferences",
    exact: true,
  });
  const save = followUp.getByRole("button", {
    name: "Save follow-up preferences",
  });
  await expect(save).toBeVisible();
  const [panelSize, buttonSize] = await Promise.all([
    followUp.boundingBox(),
    save.boundingBox(),
  ]);
  expect(panelSize).not.toBeNull();
  expect(buttonSize).not.toBeNull();
  expect(buttonSize!.height).toBeLessThan(60);
  expect(buttonSize!.width).toBeLessThan(panelSize!.width / 2);
  await followUp.screenshot({
    path: evidencePath("settings-follow-up-dark.png"),
  });

  await nav
    .getByRole("link", { name: "Business records", exact: true })
    .click();
  const records = page.getByRole("region", {
    name: "Business records",
    exact: true,
  });
  await expect(
    records.getByRole("checkbox", { name: "Include deleted history" }),
  ).toBeVisible();
  const bg = (el: Element) => getComputedStyle(el).backgroundColor;
  expect(await records.evaluate(bg)).toBe(await followUp.evaluate(bg));
  expect(await records.evaluate(bg)).not.toBe("rgb(255, 255, 255)");
  await records
    .getByRole("heading", { name: "Business records", exact: true })
    .screenshot({
      path: evidencePath("settings-records-heading-dark.png"),
    });

  await page.goto("/invoices");
  await page.getByRole("button", { name: "New invoice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New invoice", exact: true });
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () =>
      dialog.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return Math.max(
          Math.abs(x + width / 2 - innerWidth / 2),
          Math.abs(y + height / 2 - innerHeight / 2),
        );
      }),
    )
    .toBeLessThan(2);
  await page.screenshot({
    path: evidencePath("invoice-centered-dark.png"),
    animations: "disabled",
  });
});
