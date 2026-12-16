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
      page.getByRole("heading", { name: /Know what you’re owed/ }),
    ).toBeVisible();
    await expect(page.locator(".rotating-word-probe")).toHaveCount(1);
    await expect(page.locator(".site-header")).toHaveCSS("height", "82px");
    await expect(
      page.getByRole("region", { name: "Cetld product overview" }),
    ).toBeVisible();
    await page.screenshot({
      path: evidencePath(`cetld-next-home-${width}-20261124.png`),
      fullPage: true,
    });
    await page.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "Welcome back.", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Get it cetld/ }),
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
test("the public app entry opens Clerk sign-in and signup has a direct entry", async ({
  page,
}) => {
  await blockFixtureClerkFrontend(page);
  await page.goto("/app/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.goto("/signup");
  await expect(page).toHaveURL(/\/signup$/);
  await expect(
    page.getByRole("heading", { name: "Your business starts here" }),
  ).toBeVisible();
});

test("the public footer links open the original legal pages while signed out", async ({
  page,
}) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await footer.getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(
    page.getByRole("heading", { name: "Privacy Policy" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Terms", exact: true }).click();
  await expect(page).toHaveURL(/\/terms$/);
  await expect(
    page.getByRole("heading", { name: "Terms of Service" }),
  ).toBeVisible();
});

test("a new verified Clerk account gets only its own workspace without an invitation", async ({
  request,
}) => {
  const headers = {
    authorization: "Bearer " + fixtureSession("user_fixture_new_signup").token,
  };
  const response = await request.get("/api/v1/workspaces", { headers });
  expect(response.ok()).toBe(true);
  const result = await response.json();
  expect(result.data).toHaveLength(1);
  expect(result.data[0]).toMatchObject({ name: "My business", role: "owner" });

  const foreignCustomers = await request.get(
    "/api/v1/customers?workspaceId=22222222-2222-4222-8222-222222222222",
    { headers },
  );
  expect(foreignCustomers.status()).toBe(404);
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
      page.getByRole("heading", { name: "Upcoming invoices" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Collections Pulse", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Delivery control" }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "Business", exact: true })
      .selectOption("22222222-2222-4222-8222-222222222222");
    await expect(
      page.getByRole("link", { name: "Review conversations" }),
    ).toHaveAttribute(
      "href",
      "/conversations?workspaceId=22222222-2222-4222-8222-222222222222",
    );
    const demoInvoice = page
      .getByRole("link", { name: /SYNTHETIC-HISTORY/ })
      .first();
    await expect(demoInvoice).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: evidencePath(`cetld-next-overview-${width}.png`),
      fullPage: true,
    });
    await page
      .getByRole("region", { name: "Upcoming invoices", exact: true })
      .screenshot({ path: evidencePath(`next-upcoming-${width}.png`) });
    const filter = page.getByLabel("Filter invoice status");
    const search = page.getByLabel("Search invoices");
    await search.fill("SYNTHETIC-HISTORY");
    await expect(demoInvoice).toBeVisible();
    await filter.selectOption("overdue");
    await expect(
      page.getByText("No matching invoices", { exact: true }),
    ).toBeVisible();
    await filter.selectOption("all");
    await expect(demoInvoice).toBeVisible();
    await demoInvoice.click();
    await expect(
      page.getByRole("heading", { name: "SYNTHETIC-HISTORY" }),
    ).toBeVisible();
    await page.goto("/app");
    if (width < 800) {
      await page.getByRole("button", { name: "Open navigation" }).click();
    }
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Invoices", exact: true })
      .click();
    await expect(page).toHaveURL(/\/invoices$/);
    await expect(
      page.getByRole("heading", { name: "Invoice ledger", level: 1 }),
    ).toBeVisible();
  }
});
