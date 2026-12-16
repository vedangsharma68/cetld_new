import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { documentWithText } from "../fixtures/invoice-document.mjs";
import { createNemotronInvoiceReader } from "@/server/modules/invoices/nemotron-invoice-reader";

const invoice = {
  invoiceNumber: "SYN-217",
  amount: "9007199254740993.01",
  currency: "INR",
  customerName: "Synthetic customer",
  issueDate: "2026-01-01",
  dueDate: null,
};

function mockProvider(fields: object = invoice) {
  return vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [
        { finish_reason: "stop", message: { content: JSON.stringify(fields) } },
      ],
    }),
  );
}

describe("Nemotron invoice reading", () => {
  it("sends only the image with private routing requirements and preserves exact decimal strings", async () => {
    const raster = await sharp(Buffer.alloc(4 * 4 * 3, 240), {
      raw: { width: 4, height: 4, channels: 3 },
    })
      .png()
      .toBuffer();
    const provider = mockProvider();
    const read = createNemotronInvoiceReader("test-key", provider);
    await expect(
      read(raster, "image/png", new AbortController().signal),
    ).resolves.toEqual(invoice);

    const [url, options] = provider.mock.calls[0]!;
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const payload = JSON.parse(String(options?.body));
    expect(payload).toMatchObject({
      model: "nvidia/nemotron-3.5-super-vl:free",
      provider: { allow_fallbacks: false, data_collection: "deny", zdr: true },
    });
    expect(payload.messages[1].content).toEqual([
      { type: "text", text: expect.any(String) },
      {
        type: "image_url",
        image_url: {
          url: `data:image/png;base64,${raster.toString("base64")}`,
        },
      },
    ]);
    expect(payload).not.toHaveProperty("tools");
  });

  it("rasterizes a PDF before invoking a vision model that accepts images", async () => {
    const pdf = documentWithText(
      "INVOICE SYN-217\nGrand total INR 9007199254740993.01",
    );
    const provider = mockProvider();
    const read = createNemotronInvoiceReader("test-key", provider);
    await expect(
      read(pdf, "application/pdf", new AbortController().signal),
    ).resolves.toEqual(invoice);

    const payload = JSON.parse(String(provider.mock.calls[0]?.[1]?.body));
    const url = payload.messages[1].content[1].image_url.url as string;
    expect(url).toMatch(/^data:image\/jpeg;base64,/);
    const raster = Buffer.from(url.split(",")[1]!, "base64");
    const rendered = await sharp(raster).stats();
    expect(rendered.channels.some((channel) => channel.min < 100)).toBe(true);
  });

  it("rejects approximate numbers in the model response", async () => {
    const read = createNemotronInvoiceReader(
      "test-key",
      mockProvider({ ...invoice, amount: 9007199254740993 }),
    );
    await expect(
      read(Buffer.from("invoice"), "image/png", new AbortController().signal),
    ).rejects.toThrow();
  });
});
