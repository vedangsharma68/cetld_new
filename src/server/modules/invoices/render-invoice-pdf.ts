import "server-only";

export async function renderInvoicePdf(
  bytes: Buffer,
  signal: AbortSignal,
  maxPages: number,
) {
  const { createCanvas } = await import("@napi-rs/canvas");
  // @ts-expect-error PDF.js does not publish a declaration for its worker entry.
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  const task = getDocument({
    data: Uint8Array.from(bytes),
    isEvalSupported: false,
    maxImageSize: 20_000_000,
    stopAtErrors: true,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const destroy = () => task.destroy().catch(() => {});
  const abort = () => void destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const document = await task.promise;
    if (document.numPages > maxPages)
      throw new Error("Too many pages for visual review");
    const pages: Buffer[] = [];
    for (let index = 1; index <= document.numPages; index++) {
      signal.throwIfAborted();
      const page = await document.getPage(index);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: 1800 / Math.max(original.width, original.height),
      });
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height),
      );
      await page.render({
        canvas: null,
        canvasContext: canvas.getContext(
          "2d",
        ) as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      pages.push(canvas.toBuffer("image/jpeg", 85));
      page.cleanup();
    }
    return pages;
  } finally {
    signal.removeEventListener("abort", abort);
    await destroy();
  }
}
