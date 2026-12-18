import { expect, test } from "@playwright/test";
import { fixtureSession, signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";

const primary = "22222222-2222-4222-8222-222222222222";
const secondary = "77777777-7777-4777-8777-777777777777";
const endpoint = "/api/v1/assistant/proposals";
const headers = { origin: "http://localhost:3107" };
const number = "SYNTHETIC-WEB-REVIEW";

test("Assistant keeps a draft proposal in its thread and confirms exactly once", async ({
  page,
  request,
}) => {
  await signInFixture(page);
  await page.goto(`/assistant?workspaceId=${primary}`);
  await page.getByRole("button", { name: "Prepare invoice draft" }).click();
  const form = page.getByRole("form", { name: "Prepare a draft invoice" });
  await form.getByLabel("Invoice number").fill(number);
  await form.getByLabel("Amount", { exact: true }).fill("9007199254740993.01");
  await form.getByLabel("Due date").fill("2027-01-14");
  const prepared = page.waitForResponse(
    (response) =>
      response.url().endsWith(endpoint) &&
      response.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Review draft" }).click();
  const response = await prepared;
  expect(response.status(), await response.text()).toBe(200);
  const pending = (await response.json()).data;
  expect(pending).toMatchObject({
    state: "pending",
    invoiceId: null,
    source: "form",
  });
  const count = async () =>
    (
      await (
        await page.request.get(
          `/api/v1/invoices?workspaceId=${primary}&search=${number}`,
        )
      ).json()
    ).meta.total;
  expect(await count()).toBe(0);
  const foreign = {
    authorization: "Bearer " + fixtureSession("user_fixture_foreign").token,
  };
  expect(
    (
      await request.get(`${endpoint}?workspaceId=${primary}`, {
        headers: foreign,
      })
    ).status(),
  ).toBe(404);
  const confirm = {
    action: "confirm",
    workspaceId: primary,
    proposalId: pending.id,
    confirmed: true,
  };
  expect(
    (
      await request.post(endpoint, {
        headers: { ...headers, ...foreign },
        data: confirm,
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await page.request.post(endpoint, {
        headers,
        data: { ...confirm, workspaceId: secondary },
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await page.request.post(endpoint, {
        headers,
        data: { ...confirm, draft: { amount: "0.01" } },
      })
    ).status(),
  ).toBe(422);
  expect(await count()).toBe(0);

  await page.reload();
  const card = page
    .getByRole("region", { name: "Business action confirmation" })
    .filter({ hasText: number });
  await expect(card).toContainText("₹9,00,71,99,25,47,40,993.01");
  await card.screenshot({
    path: evidencePath("cetld-assistant-review-card.png"),
    animations: "disabled",
  });
  const clicked = page.waitForRequest(
    (request) =>
      request.url().endsWith(endpoint) && request.method() === "POST",
  );
  await card.getByRole("button", { name: "Confirm", exact: true }).click();
  await clicked;
  const replay = await page.request.post(endpoint, { headers, data: confirm });
  expect(replay.status(), await replay.text()).toBe(200);
  const saved = (await replay.json()).data;
  expect(saved).toMatchObject({
    state: "confirmed",
    invoiceId: expect.any(String),
  });
  expect(await count()).toBe(1);
  await expect(
    card.getByRole("link", { name: "Confirmed · View draft invoice" }),
  ).toBeVisible();
  await card
    .getByRole("link", { name: "Confirmed · View draft invoice" })
    .click();
  await expect(page).toHaveURL(`/invoices/${saved.invoiceId}`);
  await expect(
    page.getByRole("heading", { name: number, exact: true }),
  ).toBeVisible();
});

test("cancel persists and free-form requests fail closed without a provider", async ({
  page,
}) => {
  await signInFixture(page);
  const draft = {
    invoiceNumber: "SYNTHETIC-CANCELLED",
    amount: "7.43",
    currency: "INR",
    dueDate: null,
  };
  const input = {
    action: "prepare",
    workspaceId: primary,
    requestId: "aef1dddd-ba5c-4d3b-a717-da367622be06",
    draft,
  };
  const prepare = await page.request.post(endpoint, { headers, data: input });
  expect(prepare.status(), await prepare.text()).toBe(200);
  const { id } = (await prepare.json()).data;
  const duplicate = await page.request.post(endpoint, { headers, data: input });
  expect((await duplicate.json()).data.id).toBe(id);
  expect(
    (
      await page.request.post(endpoint, {
        headers,
        data: { ...input, requestId: "d8623889-45f5-474d-987c-a1277505af48" },
      })
    ).status(),
  ).toBe(409);

  await page.goto(`/assistant?workspaceId=${primary}`);
  const card = page
    .getByRole("region", { name: "Business action confirmation" })
    .filter({ hasText: draft.invoiceNumber });
  await card.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    card.getByText("Canceled. No invoice was created."),
  ).toBeVisible();
  await page.reload();
  await expect(
    card.getByText("Canceled. No invoice was created."),
  ).toBeVisible();
  expect(
    (
      await page.request.post(endpoint, {
        headers,
        data: {
          action: "confirm",
          workspaceId: primary,
          proposalId: id,
          confirmed: true,
        },
      })
    ).status(),
  ).toBe(409);
  const plan = await page.request.post(endpoint, {
    headers,
    data: {
      action: "plan",
      workspaceId: primary,
      requestId: "3831c7cd-e434-422b-8b22-a112c1bae316",
      message: "Prepare an unlinked synthetic INR 7.43 draft.",
    },
  });
  expect(plan.status()).toBe(503);
  expect((await plan.json()).error.code).toBe("ASSISTANT_MODEL_UNAVAILABLE");
  const list = await page.request.get(
    `/api/v1/invoices?workspaceId=${primary}&search=${draft.invoiceNumber}`,
  );
  expect((await list.json()).meta.total).toBe(0);
});

test("draft history failures leave ledger summaries usable in dark mode", async ({
  page,
}) => {
  await signInFixture(page);
  await page.addInitScript(() => localStorage.setItem("cetld.theme", "dark"));
  let releaseDraftRequest!: () => void;
  const requestHeld = new Promise<void>((resolve) => {
    releaseDraftRequest = resolve;
  });
  let draftsAvailable = false;
  await page.route("**/api/v1/assistant/proposals?*", async (route) => {
    await requestHeld;
    if (draftsAvailable) {
      await route.continue();
    } else {
      await route.fulfill({
        status: 500,
        json: {
          success: false,
          error: { code: "INTERNAL_ERROR", message: "Something went wrong" },
        },
      });
    }
  });
  await page.goto(`/assistant?workspaceId=${primary}`);
  const thread = page.getByRole("log");
  try {
    await expect(
      thread.getByRole("status", { name: "Loading" }).locator("div").first(),
    ).toHaveCSS("background-color", "rgb(33, 56, 45)");
  } finally {
    releaseDraftRequest();
  }

  const error = thread
    .getByRole("alert")
    .filter({ hasText: "Invoice drafts unavailable" });
  await expect(error).toHaveCSS("background-color", "rgb(23, 39, 33)");
  const message = page.getByRole("textbox", { name: "Ask Cetld Assistant" });
  await message.fill("What needs my attention today?");
  await message.press("Enter");
  await expect(thread.getByText("Your collections priorities")).toBeVisible();
  await expect(error).toBeVisible();

  draftsAvailable = true;
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(error).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Prepare invoice draft" }),
  ).toBeVisible();
});
