import { test, expect } from "@playwright/test";

test("Clerk signup keeps the business setup and invitation destinations", async ({
  page,
}) => {
  await page.goto("/signup");
  await expect(
    page.getByRole("heading", { name: "Your business starts here" }),
  ).toBeVisible();
  await expect(page.getByLabel("Business name (optional)")).toBeVisible();
  const code = "a".repeat(64);
  await page.goto("/invite?code=" + code);
  await expect(
    page.getByRole("heading", { name: "You’re invited" }),
  ).toBeVisible();
  for (const label of ["Sign in", "Create an account"]) {
    const href = await page
      .getByRole("link", { name: label })
      .getAttribute("href");
    expect(
      new URL(href!, "http://localhost:3107").searchParams.get("redirect_url"),
    ).toBe("/invite?code=" + code);
  }
});
