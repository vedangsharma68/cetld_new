import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { invoiceFileSignatureMatches } from "@/shared/invoice-file-types";
import { extractInvoiceOffline } from "../../../../ai/extraction.mjs";
import { offlineReviewDraft } from "../../../../ai/offline-invoice-review.mjs";
import type { HostedOwnerReview, whatsappEvents } from "@/server/db/schema";
import { preservePrintedMoney } from "../workers/printed-money";

const maxBytes = 10 * 1024 * 1024;
const metaId = /^[0-9]{1,32}$/;
const normalizeHash = (value: string) =>
  /^[a-f0-9]{64}$/i.test(value)
    ? value.toLowerCase()
    : /^[A-Za-z0-9+/]{43}=$/.test(value)
      ? Buffer.from(value, "base64").toString("hex")
      : null;
const infoSchema = z.object({
  id: z.string(),
  url: z.string(),
  sha256: z.string(),
  mime_type: z.enum(["application/pdf", "image/jpeg", "image/png"]),
  file_size: z.number().int().min(1).max(maxBytes),
});

export class HostedMediaFailure extends Error {
  constructor(readonly retryable: boolean) {
    super("HOSTED_MEDIA_UNAVAILABLE");
  }
}

type MediaAccess = { token: string; graphVersion: string };
type Event = typeof whatsappEvents.$inferSelect;

async function boundedBody(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader || Number(response.headers.get("content-length")) > limit)
    throw new HostedMediaFailure(false);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > limit) throw new HostedMediaFailure(false);
      chunks.push(item.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function isHostedMedia(payload: Record<string, unknown>) {
  return (
    payload.message_type === "image" || payload.message_type === "document"
  );
}

export async function readHostedMedia(
  event: Event,
  phoneNumberId: string,
  access: MediaAccess,
  fetcher: typeof fetch,
  cancellation: { signal: AbortSignal; check: () => Promise<void> },
): Promise<Pick<HostedOwnerReview, "draft" | "media">> {
  const {
    media_id: id,
    media_mime_type: mimeType,
    media_sha256: hash,
    message_type: kind,
  } = event.payload;
  if (
    typeof id !== "string" ||
    !metaId.test(id) ||
    !metaId.test(phoneNumberId) ||
    typeof hash !== "string" ||
    !normalizeHash(hash) ||
    typeof mimeType !== "string" ||
    !/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(access.graphVersion) ||
    (kind === "image"
      ? !["image/jpeg", "image/png"].includes(String(mimeType))
      : kind !== "document" || mimeType !== "application/pdf")
  )
    throw new HostedMediaFailure(false);

  const deadlineAt = Date.now() + 24_000;
  const signal = AbortSignal.any([
    cancellation.signal,
    AbortSignal.timeout(11_000),
  ]);
  const headers = { authorization: `Bearer ${access.token}` };
  async function get(target: URL) {
    await cancellation.check();
    signal.throwIfAborted();
    const response = await fetcher(target, {
      method: "GET",
      headers,
      redirect: "error",
      signal,
      cache: "no-store",
    });
    if (!response.ok)
      throw new HostedMediaFailure(
        response.status === 429 || response.status >= 500,
      );
    return response;
  }

  const lookup = new URL(
    `https://graph.facebook.com/${access.graphVersion}/${id}`,
  );
  lookup.searchParams.set("phone_number_id", phoneNumberId);
  const raw = await boundedBody(await get(lookup), 16_384);
  let info;
  try {
    info = infoSchema.parse(JSON.parse(raw.toString("utf8")));
  } catch {
    throw new HostedMediaFailure(false);
  }
  const expectedHash = normalizeHash(hash);
  if (
    info.id !== id ||
    info.mime_type !== mimeType ||
    normalizeHash(info.sha256) !== expectedHash
  )
    throw new HostedMediaFailure(false);
  let target: URL;
  try {
    target = new URL(info.url);
  } catch {
    throw new HostedMediaFailure(false);
  }
  // Only Meta's media host may receive the media credential.
  if (
    target.origin !== "https://lookaside.fbsbx.com" ||
    target.username ||
    target.password ||
    target.hash
  )
    throw new HostedMediaFailure(false);
  const response = await get(target);
  if (
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    mimeType
  )
    throw new HostedMediaFailure(false);
  const bytes = await boundedBody(response, maxBytes);
  await cancellation.check();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (
    bytes.length !== info.file_size ||
    sha256 !== expectedHash ||
    !invoiceFileSignatureMatches(mimeType, bytes)
  )
    throw new HostedMediaFailure(false);

  const extracted = await extractInvoiceOffline({
    bytes,
    mimeType,
    deadlineAt,
    signal: cancellation.signal,
  });
  return {
    draft: offlineReviewDraft(preservePrintedMoney(extracted), event.id, {
      exactMoney: true,
    }),
    media: { id, mimeType, size: bytes.length, sha256 },
  };
}
