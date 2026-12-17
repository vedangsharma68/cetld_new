import { createServer } from "node:http";
import { once } from "node:events";
import sharp from "sharp";
import { expect, test } from "@playwright/test";
import { fixtureSession, signInFixture } from "./clerk-session";
import { evidencePath } from "./evidence";
import { documentWithText } from "../../fixtures/invoice-document.mjs";

const workspace = "22222222-2222-4222-8222-222222222222";
const owner = "11111111-1111-4111-8111-111111111111";
async function syntheticInvoice() {
  const lines = [
    "SYNTHETIC TEST INVOICE",
    "Invoice No: PHOTO-1001",
    "Invoice Date: 2026-01-08",
    "Due Date: 2026-02-08",
    "Bill To: Example Test Customer",
    "Currency: INR",
    "Subtotal: INR 4490.00",
    "Tax: INR 0.00",
    "Grand Total: INR 4490.00",
    "Total in words: FOUR THOUSAND FOUR HUNDRED AND NINETY RUPEES ONLY",
  ];
  const text = lines
    .map(
      (line, index) =>
        `<text x="55" y="${88 + index * 63}" font-size="${index === 9 ? 27 : 39}">${line}</text>`,
    )
    .join("");
  const graphic = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="725"><rect width="100%" height="100%" fill="white"/><g fill="black" font-family="DejaVu Sans, sans-serif">${text}</g></svg>`;
  return sharp(Buffer.from(graphic)).png().toBuffer();
}

const pdfBytes = () =>
  documentWithText(
    [
      "SYNTHETIC TEST INVOICE",
      "Invoice No: PDF-1001",
      "Invoice Date: 2026-01-08",
      "Due Date: 2026-02-08",
      "Bill To: PDF Example Customer",
      "Currency: USD",
      "Subtotal: USD 428.25",
      "Tax: USD 21.88",
      "Grand Total: USD 450.13",
    ].join("\n"),
  );

const examples = [
  {
    extension: "png",
    mimeType: "image/png",
    bytes: syntheticInvoice,
    invoiceNumber: "PHOTO-1001",
    amount: "4490",
    currency: "INR",
    customer: "Example Test Customer",
    viewport: { width: 390, height: 844 },
  },
  {
    extension: "pdf",
    mimeType: "application/pdf",
    bytes: async () => pdfBytes(),
    invoiceNumber: "PDF-1001",
    amount: "450.13",
    currency: "USD",
    customer: "PDF Example Customer",
    viewport: { width: 1280, height: 900 },
  },
];
for (const example of examples) {
  test(`extracts correct ${example.extension} fields, saves an exact draft and retains a private original`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const objects = new Map<string, { mimeType: string; bytes: Buffer }>();
    const permissions = {
      "Access-Control-Allow-Origin": "http://localhost:3107",
      "Access-Control-Allow-Methods": "PUT, GET, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, x-upsert",
    };
    const storage = createServer(async (incoming, response) => {
      const url = new URL(incoming.url ?? "", "http://127.0.0.1:54321");
      const match =
        /^\/storage\/v1(\/object\/(?:upload\/sign|info|sign))\/invoices\/([\w./-]+)$/.exec(
          url.pathname,
        );
      if (!match) {
        response.writeHead(404).end();
        return;
      }
      const [, endpoint, path] = match;
      const json = (value: object, status = 200) =>
        response
          .writeHead(status, { "Content-Type": "application/json" })
          .end(JSON.stringify(value));
      if (incoming.method === "OPTIONS") {
        response.writeHead(204, permissions).end();
        return;
      }
      if (incoming.method === "POST" && endpoint === "/object/upload/sign") {
        json({ url: `${endpoint}/invoices/${path}?token=synthetic-upload` });
        return;
      }
      if (
        incoming.method === "PUT" &&
        endpoint === "/object/upload/sign" &&
        url.searchParams.get("token") === "synthetic-upload"
      ) {
        const chunks: Buffer[] = [];
        for await (const part of incoming) chunks.push(part);
        objects.set(path, {
          mimeType: String(incoming.headers["content-type"]),
          bytes: Buffer.concat(chunks),
        });
        response.writeHead(200, permissions).end();
        return;
      }
      const object = objects.get(path);
      if (!object) {
        json({ message: "Object not found" }, 404);
        return;
      }
      if (endpoint === "/object/info") {
        json({ size: object.bytes.length, contentType: object.mimeType });
      } else if (incoming.method === "POST" && endpoint === "/object/sign") {
        json({
          signedURL: `${endpoint}/invoices/${path}?token=synthetic-download`,
        });
      } else if (
        incoming.method === "GET" &&
        endpoint === "/object/sign" &&
        url.searchParams.get("token") === "synthetic-download"
      ) {
        response
          .writeHead(200, { "Content-Type": object.mimeType })
          .end(object.bytes);
      } else {
        json({ message: "Object is private" }, 403);
      }
    }).listen(54321, "127.0.0.1");
    await once(storage, "listening");
    try {
      const bytes = await example.bytes();
      const foreign = {
        origin: "http://localhost:3107",
        authorization: "Bearer " + fixtureSession("user_fixture_foreign").token,
      };
      const reviewPath =
        "/api/v1/invoices/photo-review?workspaceId=" + workspace;
      expect(
        (
          await request.post(reviewPath, {
            headers: { ...foreign, "Content-Type": example.mimeType },
            data: bytes,
          })
        ).status(),
      ).toBe(404);
      await signInFixture(page);
      await page.setViewportSize(example.viewport);
      const createdCustomer = await page.request.post("/api/v1/customers", {
        headers: { origin: "http://localhost:3107" },
        data: { workspaceId: workspace, name: example.customer },
      });
      expect(createdCustomer.status()).toBe(201);
      const customer = (await createdCustomer.json()).data;
      await page.goto("/invoices?workspaceId=" + workspace);
      await page
        .getByRole("button", { name: "New invoice", exact: true })
        .click();
      const file = {
        name: `synthetic.${example.extension}`,
        mimeType: example.mimeType,
        buffer: bytes,
      };
      if (example.extension === "png") {
        await page
          .getByRole("region", { name: "Upload an invoice" })
          .screenshot({
            path: evidencePath("invoice-upload-picker-mobile.png"),
          });
        const chooser = page.waitForEvent("filechooser");
        await page
          .getByRole("button", { name: /Choose an invoice file/ })
          .click();
        await (await chooser).setFiles(file);
      } else {
        const transfer = await page.evaluateHandle(
          ({ data, name, mimeType }) => {
            const result = new DataTransfer();
            result.items.add(
              new File([new Uint8Array(data)], name, { type: mimeType }),
            );
            return result;
          },
          { data: [...bytes], name: file.name, mimeType: file.mimeType },
        );
        await page
          .getByRole("button", { name: /Choose an invoice file/ })
          .dispatchEvent("drop", { dataTransfer: transfer });
        await transfer.dispose();
      }
      await expect(page.getByText(file.name, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Replace" })).toBeVisible();
      if (example.extension === "png")
        await expect(page.getByAltText("Original invoice photo")).toBeVisible();
      else
        await expect(
          page.getByRole("link", { name: "Open original PDF" }),
        ).toHaveAttribute("href", /^blob:/);
      const amount = page.getByLabel("Amount", { exact: true });
      await expect(amount).toHaveAttribute("required", "");
      await expect(
        page.getByLabel("Currency", { exact: true }),
      ).toHaveAttribute("required", "");
      await expect(
        page
          .locator("#new-invoice label .text-red-600")
          .filter({ hasText: "*" }),
      ).toHaveCount(2);
      await expect(amount).toHaveValue(
        example.extension === "png" ? /^4490(?:\.00)?$/ : "450.13",
        { timeout: 55_000 },
      );
      await expect(
        page.getByLabel("Invoice number", { exact: true }),
      ).toHaveValue(example.invoiceNumber);
      await expect(page.getByLabel("Currency", { exact: true })).toHaveValue(
        example.currency,
      );
      await expect(
        page.getByLabel("Invoice date", { exact: true }),
      ).toHaveValue("2026-01-08");
      await expect(page.getByLabel("Due date", { exact: true })).toHaveValue(
        "2026-02-08",
      );
      await expect(
        page.getByText("Verify the suggested fields", { exact: false }),
      ).toBeVisible();
      await expect(page.getByLabel("Find a customer")).toHaveValue(
        example.customer,
      );
      await expect(
        page.getByRole("combobox", { name: "Customer", exact: true }),
      ).toHaveValue("");
      await page.locator("#new-invoice").screenshot({
        path: evidencePath(`invoice-upload-${example.extension}.png`),
      });
      await page.getByRole("region", { name: "The essentials" }).screenshot({
        path: evidencePath(`invoice-upload-${example.extension}-details.png`),
      });
      await page
        .getByRole("combobox", { name: "Customer", exact: true })
        .selectOption(customer.id);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(example.viewport.width);
      const replacement = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Replace" }).click();
      await (
        await replacement
      ).setFiles({
        name: "wrong-type.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("synthetic invalid replacement"),
      });
      await expect(
        page.getByText("Choose a PDF, JPEG, PNG, or WebP file up to 10 MB."),
      ).toBeVisible();
      await expect(page.getByText(file.name, { exact: true })).toBeVisible();
      const savedAmount =
        example.extension === "png" ? "9007199254740993.01" : example.amount;
      if (example.extension === "png") await amount.fill(savedAmount);
      await page
        .getByRole("button", { name: "Add invoice", exact: true })
        .click();
      const row = page
        .getByRole("row")
        .filter({ hasText: example.invoiceNumber });
      await expect(row).toContainText(`${example.currency} ${savedAmount}`);
      await expect(row).toContainText("Uploaded");
      await row.getByRole("link", { name: example.invoiceNumber }).click();
      await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
      await expect(
        page.getByText(example.customer, { exact: true }),
      ).toBeVisible();
      const id = page.url().split("/").at(-1);
      expect(objects.get(`${owner}/${id}.${example.extension}`)).toEqual({
        bytes,
        mimeType: example.mimeType,
      });
      const download = await page.request.get(
        `/api/v1/invoices/${id}/download-url`,
      );
      expect(download.status()).toBe(200);
      const { data } = await download.json();
      expect(data.expiresIn).toBe(60);
      expect(
        (
          await request.get(`/api/v1/invoices/${id}/download-url`, {
            headers: foreign,
          })
        ).status(),
      ).toBe(404);
      expect(
        (
          await request.get(data.url.replace("?token=synthetic-download", ""))
        ).status(),
      ).toBe(403);
    } finally {
      storage.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        storage.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
}

test("selecting a PDF automatically fills blank fields and preserves an amount edited during extraction", async ({
  page,
}) => {
  await signInFixture(page);
  await page.goto("/invoices?workspaceId=" + workspace);
  await page.getByRole("button", { name: "New invoice", exact: true }).click();

  let release!: () => void;
  const holdResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/invoices/photo-review?*", async (route) => {
    await holdResponse;
    await route.continue();
  });
  await page.getByLabel("Invoice file").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: pdfBytes(),
  });
  try {
    await expect(
      page.getByRole("link", { name: "Open original PDF" }),
    ).toBeVisible();
    await expect(page.getByText("Reading invoice…")).toBeVisible();
    await page
      .getByLabel("Amount", { exact: true })
      .fill("9007199254740993.01");
  } finally {
    release();
  }
  await expect(page.getByLabel("Invoice number", { exact: true })).toHaveValue(
    "PDF-1001",
    { timeout: 55_000 },
  );
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue(
    "9007199254740993.01",
  );
  await page.getByRole("button", { name: "Remove file" }).click();
  await expect(page.getByLabel("Invoice number", { exact: true })).toHaveValue(
    "",
  );
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue(
    "9007199254740993.01",
  );
});
