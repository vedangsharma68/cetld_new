import {
  blockFixtureClerkFrontend,
  fixtureSession,
  signInFixture,
} from "./clerk-session";
import { evidencePath } from "./evidence";
import { test, expect } from "@playwright/test";
test("landing and login fit desktop and narrow mobile", async ({ page }) => {
  await blockFixtureClerkFrontend(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: /Keep your business/ }),
    ).toBeVisible();
    await page.screenshot({
      path: evidencePath(`cetld-next-home-${width}-20261124.png`),
      fullPage: true,
    });
    await page.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "Welcome back", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Consider it booked/ }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: evidencePath(`cetld-next-login-${width}-20261124.png`),
      fullPage: true,
    });
  }
});
test("signed-out customer route redirects and API401", async ({
  page,
  request,
}) => {
  await page.goto("/customers");
  await expect(page).toHaveURL(/\/login$/);
  const response = await request.get(
    "/api/v1/customers?workspaceId=11111111-1111-4111-8111-111111111111",
  );
  expect(response.status()).toBe(401);
  expect(await response.json()).toMatchObject({
    success: false,
    error: { code: "UNAUTHORIZED", requestId: expect.any(String) },
  });
});
test("dependency health requires a signed-in Clerk user", async ({
  request,
}) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(401);
  expect(await response.json()).toMatchObject({
    success: false,
    error: { code: "UNAUTHORIZED" },
  });
});
test("wrong-origin authenticated writes are rejected", async ({ request }) => {
  const response = await request.post("/api/v1/invites/accept", {
    headers: {
      origin: "https://untrusted.invalid",
      authorization: "Bearer " + fixtureSession().token,
    },
    data: {},
  });
  expect(response.status()).toBe(403);
});

test("future dashboard routes are gated by default", async ({ page }) => {
  await page.goto("/settings/future-module");
  await expect(page).toHaveURL(/\/login$/);
});

test("the protected app opens the overview and preserves mobile navigation", async ({
  page,
}) => {
  await signInFixture(page);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/app");
    await expect(
      page.getByRole("heading", { name: "Recent invoices" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Collections Pulse", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: evidencePath(`cetld-next-overview-${width}.png`),
      fullPage: true,
    });
    if (width < 800) {
      await page.getByRole("button", { name: "Open navigation" }).click();
    }
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Invoices", exact: true })
      .click();
    await expect(page).toHaveURL(/\/invoices$/);
    await expect(
      page.getByRole("heading", { name: "Invoices", exact: true }),
    ).toBeVisible();
  }
});
