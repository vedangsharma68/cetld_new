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

    const upcoming = page.getByRole("heading", { name: "Upcoming invoices" });
    await upcoming.scrollIntoViewIfNeeded();
    await expect(upcoming).toBeInViewport();
    await page.screenshot({
      path: evidencePath("mobile-dashboard-loaded.png"),
    });

    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.locator("#app-navigation")).toHaveClass(/open/);
    await page.screenshot({
      path: evidencePath("next-navigation-mobile.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator("#app-navigation")).not.toHaveClass(/open/);
    await expect(page.locator("main[inert]")).toHaveCount(0);
    await page.screenshot({
      path: evidencePath("mobile-dashboard-after-rotation.png"),
    });
    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Invoice ledger", level: 1 }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#app-navigation")).not.toHaveClass(/open/);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Overview", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Collections Pulse" }),
    ).toBeVisible();
    await expect(page.locator("#app-navigation")).not.toHaveClass(/open/);
  } finally {
    await page.close();
  }
});

test("a touch on the invoice filter chevron reaches the control after scrolling up", async ({
  browser,
}) => {
  const page = await browser.newPage({
    ...devices["iPhone 13"],
    viewport: { width: 390, height: 664 },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  try {
    await signInFixture(page);
    await page.goto("/app/index.html");
    await expect(page).toHaveURL(/\/app$/);
    await page.getByRole("button", { name: "Toggle dark mode" }).click();
    await expect(page.locator(".legacy-ui")).toHaveClass(/dark/);
    const filter = page.getByLabel("Filter invoice status");
    await expect(filter).toBeAttached();
    await expect(
      page.getByRole("heading", { name: "Collections Pulse" }),
    ).toBeVisible();
    const scrollTop = await filter.evaluate((select) => {
      const viewport = select.closest(".content")!;
      const launcher = document.querySelector<HTMLElement>(".assistant-fab")!;
      const { top, height } = select.getBoundingClientRect();
      const anchor =
        innerHeight -
        parseFloat(getComputedStyle(launcher).bottom) -
        launcher.offsetHeight / 2;
      return viewport.scrollTop + top + height / 2 - anchor;
    });
    const scrollport = page.locator("main .content");
    await scrollport.evaluate((element, y) => {
      element.scrollTop = y;
    }, scrollTop + 18);
    await expect(page.locator(".legacy-ui")).toHaveClass(
      /assistant-fab-hidden/,
    );
    await scrollport.evaluate((element, y) => {
      element.scrollTop = y;
    }, scrollTop);
    await expect(page.locator(".legacy-ui")).not.toHaveClass(
      /assistant-fab-hidden/,
    );
    const point = await filter.evaluate((select) => {
      const rect = select.getBoundingClientRect();
      const launcher = document.querySelector<HTMLElement>(".assistant-fab")!;
      const { left, right } = launcher.getBoundingClientRect();
      const bottom =
        innerHeight - parseFloat(getComputedStyle(launcher).bottom);
      const x = Math.round(rect.right - 12),
        y = Math.round(rect.top + rect.height / 2);
      return {
        x,
        y,
        overlapsUnshiftedLauncher:
          x >= left &&
          x < right &&
          y >= bottom - launcher.offsetHeight &&
          y < bottom,
      };
    });
    expect(point.overlapsUnshiftedLauncher).toBe(true);
    expect(
      await scrollport.evaluate(
        (element) => element.getBoundingClientRect().bottom,
      ),
    ).toBeCloseTo(664, 0);
    await expect
      .poll(() =>
        filter.evaluate(
          (element, { x, y }) => document.elementFromPoint(x, y) === element,
          point,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: evidencePath("next-shell-filter-after-scroll.png"),
    });
    await filter.evaluate((element) =>
      element.addEventListener(
        "pointerdown",
        (event) => {
          element.setAttribute(
            "data-test-pointer",
            (event as PointerEvent).pointerType,
          );
        },
        { once: true },
      ),
    );
    await page.touchscreen.tap(point.x, point.y);
    await expect(filter).toHaveAttribute("data-test-pointer", "touch");
  } finally {
    await page.close();
  }
});

for (const width of [320, 390]) {
  test(`key screens and the invoice dialog fit a ${width}px touch viewport`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const page = await browser.newPage({
      ...devices["iPhone 13"],
      viewport: { width, height: 664 },
      screen: { width, height: 664 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    try {
      await signInFixture(page);
      for (const path of [
        "/app",
        "/invoices",
        "/customers",
        "/assistant",
        "/conversations",
        "/payments",
        "/connections",
        "/settings",
      ]) {
        await page.goto(path);
        await expect(
          page.getByRole("main").getByRole("heading", { level: 1 }),
        ).toBeVisible();
        await expect(
          page.getByRole("status", { name: "Loading", exact: true }),
        ).toHaveCount(0);
        const widths = await page.locator("main .content").evaluate((el) => ({
          scroll: el.scrollWidth,
          client: el.clientWidth,
          document: document.documentElement.scrollWidth,
        }));
        expect(widths.scroll, path).toBeLessThanOrEqual(widths.client);
        expect(widths.document, path).toBeLessThanOrEqual(width);
        if (path === "/invoices") {
          if (width === 320)
            await page.getByRole("button", { name: "Toggle dark mode" }).tap();
          await page
            .getByRole("button", { name: "New invoice", exact: true })
            .tap();
          await expect(
            page.getByRole("button", { name: /Choose an invoice file/ }),
          ).toBeInViewport();
          const save = page.getByRole("button", {
            name: "Add invoice",
            exact: true,
          });
          await expect(save).toBeInViewport();
          const body = page.getByRole("dialog").locator(".dialog-body");
          expect(
            await body.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBe(0);
          const amount = page.getByLabel("Amount", { exact: true });
          await amount.scrollIntoViewIfNeeded();
          await expect(amount).toHaveCSS("font-size", "16px");
          if (width === 320)
            await expect(amount).toHaveCSS("color-scheme", "dark");
          if (width === 390) {
            await page.setViewportSize({ width: 664, height: 390 });
            await amount.scrollIntoViewIfNeeded();
            await expect(amount).toBeInViewport();
            await expect(save).toBeInViewport();
            await page.setViewportSize({ width, height: 664 });
          }
          await expect(
            page.getByLabel("Amount", { exact: true }),
          ).toBeInViewport();
          await expect(save).toBeInViewport();
          await page.screenshot({
            path: evidencePath(`invoice-dialog-${width}px.png`),
          });
          await page.getByRole("button", { name: "Cancel", exact: true }).tap();
          await expect(page.getByRole("dialog")).toHaveCount(0);
        }
      }
    } finally {
      await page.close();
    }
  });
}
