import { expect, test } from "@playwright/test";
import { fixtureSession, signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";
import type {
  ActivityEntry,
  HistoryPage,
  PaymentEntry,
} from "@/shared/schemas/history.schema";

const primary = "22222222-2222-4222-8222-222222222222";
const secondary = "77777777-7777-4777-8777-777777777777";
const foreign = "44444444-4444-4444-8444-444444444444";
const headers = { origin: "http://localhost:3107" };
const member = {
  authorization:
    "Bearer " + fixtureSession("user_fixture_history_member").token,
};

test("workspace payment history preserves exact amounts, reversal receipts and scoped cursors", async ({
  page,
}) => {
  await signInFixture(page);
  const created = await page.request.post("/api/v1/invoices", {
    headers,
    data: {
      workspaceId: primary,
      amount: "9007199254740993.25",
      currency: "INR",
      invoiceNumber: "HISTORY-EXACT",
      customerId: null,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()).data;
  const small = await page.request.post("/api/v1/invoices", {
    headers,
    data: {
      workspaceId: primary,
      amount: "12.34",
      currency: "INR",
      invoiceNumber: "HISTORY-REVERSED",
      customerId: null,
    },
  });
  expect(small.status()).toBe(201);
  const { id: reversibleId } = (await small.json()).data;
  const pay = (invoiceId: string, amount: string, key: string) =>
    page.request.post(`/api/v1/invoices/${invoiceId}/payments`, {
      headers,
      data: {
        amount,
        reference: "Synthetic payment reference",
        settleRemaining: false,
        idempotencyKey: key,
      },
    });
  expect(
    (await pay(id, "9007199254740993.01", "workspace-history-first")).status(),
  ).toBe(200);
  expect(
    (await pay(reversibleId, "0.02", "workspace-history-second")).status(),
  ).toBe(200);

  const reopening = `/api/v1/invoices/${reversibleId}/reopening`;
  const key = "workspace-history-reopen";
  const prepared = await page.request.post(reopening, {
    headers,
    data: { action: "prepare", key },
  });
  expect(prepared.status()).toBe(200);
  const { id: proposalId } = (await prepared.json()).data;
  const confirmed = await page.request.post(reopening, {
    headers,
    data: {
      action: "confirm",
      key: key + "-confirm",
      proposalId,
      confirmation: "yes",
    },
  });
  expect(confirmed.status()).toBe(200);

  async function read(
    before?: string | null,
  ): Promise<HistoryPage<PaymentEntry>> {
    const params = new URLSearchParams({ workspaceId: primary, pageSize: "1" });
    if (before) params.set("before", before);
    const response = await page.request.get(`/api/v1/payments?${params}`);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  }
  const first = await read();
  expect(first.entries[0]).toMatchObject({
    invoiceNumber: "HISTORY-REVERSED",
    amount: "0.02",
    netAmount: "0.00",
    reversedAt: expect.any(String),
  });
  expect(first.nextCursor).toBeTruthy();
  const next = await read(first.nextCursor);
  expect(next.entries[0]).toMatchObject({
    invoiceNumber: "HISTORY-EXACT",
    amount: "9007199254740993.01",
    netAmount: "9007199254740993.01",
    reversedAt: null,
  });
  expect(next.entries[0]?.id).not.toBe(first.entries[0]?.id);
  expect(
    (
      await page.request.get(
        `/api/v1/payments?workspaceId=${foreign}&before=${encodeURIComponent(first.nextCursor!)}`,
      )
    ).status(),
  ).toBe(404);

  const activity = await page.request.get(
    `/api/v1/activity?workspaceId=${primary}`,
  );
  const entries = (await activity.json()).data.entries as ActivityEntry[];
  expect(entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "payment_recorded",
        amount: "9007199254740993.01",
      }),
      expect.objectContaining({
        kind: "payment_reversed",
        amount: "0.02",
      }),
    ]),
  );
  expect(await activity.text()).not.toContain("Synthetic payment reference");

  await page.goto("/payments");
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(primary);
  const row = page
    .getByRole("row")
    .filter({ hasText: "HISTORY-EXACT" })
    .filter({ hasText: "₹9,00,71,99,25,47,40,993.01" });
  await expect(row).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "HISTORY-REVERSED" }),
  ).toContainText("Original receipt retained; no refund.");
  await page.screenshot({
    path: evidencePath("cetld-workspace-payment-history.png"),
    style: ".app-footer { visibility: hidden }",
  });

  await page.goto("/app");
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(primary);
  const activityPanel = page.getByRole("region", {
    name: "Activity",
    exact: true,
  });
  await expect(
    activityPanel.getByText(/Payment reversed/).first(),
  ).toBeVisible();
  await activityPanel.screenshot({
    path: evidencePath("cetld-workspace-activity.png"),
    animations: "disabled",
    style: ".assistant-fab { visibility: hidden }",
  });
});

test("Activity exposes approval facts only to the scoped owner", async ({
  page,
  request,
}) => {
  await signInFixture(page);
  const url = `/api/v1/activity?workspaceId=${secondary}`;
  const owned = await page.request.get(url);
  expect(owned.status()).toBe(200);
  const data = (await owned.json()).data as HistoryPage<ActivityEntry>;
  const approval = data.entries.find(
    (entry) => entry.kind === "reminder_approved",
  );
  expect(approval).toMatchObject({
    invoiceNumber: "SYNTHETIC-REMINDER",
    amount: null,
  });
  expect(Object.keys(approval ?? {}).sort()).toEqual(
    [
      "amount",
      "currency",
      "customerName",
      "id",
      "invoiceNumber",
      "kind",
      "occurredAt",
    ].sort(),
  );
  expect(await owned.text()).not.toMatch(
    /Synthetic (reviewed draft|queued reminder)|12025550112/,
  );
  const first = (await (await page.request.get(url + "&pageSize=1")).json())
    .data as HistoryPage<ActivityEntry>;
  expect(first.nextCursor).toBeTruthy();
  const second = (
    await (
      await page.request.get(
        url + "&pageSize=1&before=" + encodeURIComponent(first.nextCursor!),
      )
    ).json()
  ).data as HistoryPage<ActivityEntry>;
  expect(second.entries).toHaveLength(1);
  expect(second.entries[0]?.id).not.toBe(first.entries[0]?.id);
  expect(first.entries[0]!.occurredAt >= second.entries[0]!.occurredAt).toBe(
    true,
  );
  const nonOwner = await request.get(url, { headers: member });
  expect(nonOwner.status()).toBe(200);
  expect(await nonOwner.text()).not.toContain("reminder_approved");
  expect(
    (
      await page.request.get(`/api/v1/activity?workspaceId=${foreign}`)
    ).status(),
  ).toBe(404);
});

test("owner edits existing automation settings and keeps uncertain deliveries visible", async ({
  page,
  request,
}) => {
  await signInFixture(page);
  const general = await page.request.patch("/api/v1/settings", {
    headers,
    data: {
      workspaceId: secondary,
      businessName: "Synthetic Secondary Business",
      defaultCurrency: "INR",
      defaultTimezone: "Asia/Kolkata",
    },
  });
  expect(general.status()).toBe(200);
  const endpoint = "/api/v1/settings/automation";
  const url = `${endpoint}?workspaceId=${secondary}`;
  expect((await request.get(url, { headers: member })).status()).toBe(404);
  expect(
    (await page.request.get(`${endpoint}?workspaceId=${foreign}`)).status(),
  ).toBe(404);

  const before = await page.request.get(url);
  expect(before.status()).toBe(200);
  const { data } = await before.json();
  expect(Object.keys(data).sort()).toEqual(
    [
      "businessNamed",
      "followUp",
      "ownerNumberOnFile",
      "ownerReply",
      "timezone",
    ].sort(),
  );
  expect(await before.text()).not.toMatch(
    /attested|12025550112|approvalReference/,
  );
  const deniedWrite = await request.patch(endpoint, {
    headers: { ...headers, ...member },
    data: {
      workspaceId: secondary,
      kind: "ownerReply",
      settings: data.ownerReply,
    },
  });
  expect(deniedWrite.status()).toBe(404);
  const routeChange = await page.request.patch(endpoint, {
    headers,
    data: {
      workspaceId: secondary,
      kind: "ownerReply",
      settings: { ...data.ownerReply, phone: "+12025550112" },
    },
  });
  expect(routeChange.status()).toBe(422);

  await page.goto("/settings#follow-up-preferences");
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(secondary);
  await page
    .getByRole("combobox", { name: "Default tone", exact: true })
    .selectOption("gentle");
  await page
    .getByRole("button", { name: "Insert {{invoice_number}}", exact: true })
    .click();
  await expect(page.getByLabel("Customer reminder template")).toHaveValue(
    "{{invoice_number}}",
  );
  await page
    .getByRole("button", { name: "Save follow-up preferences" })
    .click();
  await expect(
    page.getByText(
      "Follow-up preferences saved. A reminder already in progress may still arrive.",
    ),
  ).toBeVisible();
  await page.getByLabel("Assistant name").fill("Synthetic Owner Assistant");
  await page
    .getByRole("button", { name: "Save assistant preferences" })
    .click();
  await expect(page.getByText("Assistant preferences saved.")).toBeVisible();

  const saved = (await (await page.request.get(url)).json()).data;
  expect(saved.followUp).toMatchObject({
    tone: "gentle",
    reminderTemplate: "{{invoice_number}}",
    stopOnPayment: true,
  });
  expect(saved.ownerReply.assistantName).toBe("Synthetic Owner Assistant");
  const unchanged = await page.request.patch(endpoint, {
    headers,
    data: {
      workspaceId: secondary,
      kind: "followUp",
      settings: saved.followUp,
    },
  });
  expect(unchanged.status()).toBe(200);
  expect((await unchanged.json()).data.mayStillArrive).toBe(true);
  const generalView = await page.request.get(
    `/api/v1/settings?workspaceId=${secondary}`,
  );
  expect(await generalView.text()).not.toMatch(
    /followUp|ownerReply|Synthetic Owner Assistant/,
  );
  await page.getByRole("region", { name: "Follow-up preferences" }).screenshot({
    path: evidencePath("cetld-follow-up-settings.png"),
    style: ".assistant-fab { visibility: hidden }",
  });
  await page.getByRole("region", { name: "WhatsApp & assistant" }).screenshot({
    path: evidencePath("cetld-owner-reply-settings.png"),
    style: ".assistant-fab { visibility: hidden }",
  });

  await page.goto(`/conversations?workspaceId=${secondary}`);
  const message = (name: string) =>
    page.getByRole("listitem").filter({ hasText: name });
  await expect(message("Synthetic queued reminder")).toContainText("Blocked");
  await expect(
    message("Synthetic reminder with an uncertain receipt"),
  ).toContainText("Delivery uncertain · may still arrive");
});

test("Assistant ledger summaries are real, owner-only and replay safely", async ({
  page,
  request,
}) => {
  await signInFixture(page);
  const input = {
    workspaceId: secondary,
    requestId: "049c7c09-34b0-4413-8b86-831cee60b8d1",
    prompt: "monthly_collections",
  };
  const endpoint = "/api/v1/assistant";
  const url = `${endpoint}?workspaceId=${secondary}`;
  expect((await request.get(url, { headers: member })).status()).toBe(404);
  expect(
    (await page.request.get(`${endpoint}?workspaceId=${foreign}`)).status(),
  ).toBe(404);
  expect(
    (
      await request.post(endpoint, {
        headers: { ...headers, ...member },
        data: input,
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await page.request.post(endpoint, {
        headers,
        data: { ...input, message: "Unmapped free-form prompt" },
      })
    ).status(),
  ).toBe(422);
  const [first, replay] = await Promise.all([
    page.request.post(endpoint, { headers, data: input }),
    page.request.post(endpoint, { headers, data: input }),
  ]);
  expect(first.status()).toBe(200);
  expect(replay.status()).toBe(200);
  const answer = (await first.json()).data;
  expect((await replay.json()).data).toEqual(answer);
  expect(answer.answer).toContain("Recorded collections this month");
  expect(answer.answer).toContain("Business timezone: Asia/Kolkata.");
  const overview = await page.request.get(
    `/api/v1/invoices/overview?workspaceId=${secondary}`,
  );
  expect(overview.status()).toBe(200);
  for (const row of (await overview.json()).data.currencies) {
    expect(answer.answer).toContain(
      `${row.currency} ${row.collectedThisMonth}`,
    );
  }
  expect(Object.keys(answer).sort()).toEqual(
    ["id", "createdAt", "prompt", "answer"].sort(),
  );
  expect((await (await page.request.get(url)).json()).data).toEqual([answer]);

  await page.goto("/app");
  await page
    .getByRole("combobox", { name: "Business", exact: true })
    .selectOption(secondary);
  await page
    .getByRole("button", { name: "What needs my attention today?" })
    .click();
  await expect(page).toHaveURL(`/assistant?workspaceId=${secondary}`);
  await expect(
    page.getByText("Your collections priorities", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Recorded collections this month", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Your collections priorities", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: evidencePath("cetld-owner-assistant-summary.png"),
    animations: "disabled",
    style: ".app-footer { visibility: hidden }",
  });
});
