import { devices, expect, test } from "@playwright/test";
import { signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";

test("the mobile overview clears loading and releases the drawer on rotation", async ({
  browser,
}) => {
  const page = await browser.newPage({
    ...devices["iPhone 13"],
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  try {
    await signInFixture(page);
    const workspaces = Promise.withResolvers<void>();
    await page.route("**/api/v1/workspaces", async (route) => {
      await workspaces.promise;
      await route.continue();
    });

    const loading = page.getByRole("status", { name: "Loading", exact: true });
    try {
      await page.goto("/app");
      await expect(loading).toBeVisible();
    } finally {
      workspaces.resolve();
    }
    await expect(
      page.getByRole("heading", { name: "Collections Pulse" }),
    ).toBeVisible();
    await expect(loading).toHaveCount(0);

    const recent = page.getByRole("heading", { name: "Upcoming invoices" });
    await recent.scrollIntoViewIfNeeded();
    await expect(recent).toBeInViewport();
    await page.screenshot({
      path: evidencePath("mobile-dashboard-loaded.png"),
    });

    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.locator("dialog:modal")).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    // CSS alone can hide an open dialog while its modal state still traps the page.
    await expect(page.locator("dialog:modal")).toHaveCount(0);
    await page.screenshot({
      path: evidencePath("mobile-dashboard-after-rotation.png"),
    });
    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Invoices", exact: true }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("dialog:modal")).toHaveCount(0);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Overview", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Collections Pulse" }),
    ).toBeVisible();
    await expect(page.locator("dialog:modal")).toHaveCount(0);
  } finally {
    await page.close();
  }
});
