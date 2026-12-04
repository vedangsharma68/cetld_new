import "server-only";
import { createHash } from "node:crypto";
import {
  invoiceFileExtension,
  invoiceFileSignatureMatches,
} from "@/shared/invoice-file-types";
import type { supabaseAdmin } from "./supabase-admin";

export type PrivateInvoiceOriginal = {
  ownerId: string;
  invoiceId: string;
  path: string;
  mimeType: string;
  size: number;
  sha256: string;
  bytes: Buffer;
};
export type PrivateInvoiceWriter = (
  file: PrivateInvoiceOriginal,
) => Promise<void>;
const invoiceBucket = "invoices";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sha256 = (value: Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export class PrivateOriginalConflict extends Error {
  constructor() {
    super("PRIVATE_ORIGINAL_CONFLICT");
  }
}

export function createPrivateInvoiceWriter(
  storage: typeof supabaseAdmin.storage,
): PrivateInvoiceWriter {
  return async (file) => {
    const extension = invoiceFileExtension(file.mimeType);
    if (
      !extension ||
      !uuid.test(file.ownerId) ||
      !uuid.test(file.invoiceId) ||
      file.path !== `${file.ownerId}/${file.invoiceId}${extension}` ||
      file.size < 1 ||
      file.size > 10485760 ||
      file.bytes.length !== file.size ||
      !invoiceFileSignatureMatches(file.mimeType, file.bytes) ||
      sha256(file.bytes) !== file.sha256
    )
      throw new PrivateOriginalConflict();

    const bucket = await storage.getBucket(invoiceBucket);
    if (
      bucket.error ||
      bucket.data?.id !== invoiceBucket ||
      bucket.data.public !== false
    )
      throw new PrivateOriginalConflict();

    const objects = storage.from(invoiceBucket);
    // A transport failure or conflict can mean the first request stored the
    // object. The stable path can only be completed by exact read-back.
    await objects
      .upload(file.path, file.bytes, {
        contentType: file.mimeType,
        upsert: false,
      })
      .catch(() => null);
    const { data, error } = await objects.download(file.path);
    if (error || !data) throw new Error("PRIVATE_ORIGINAL_RETRY");
    if (
      data.size !== file.size ||
      data.type !== file.mimeType ||
      sha256(new Uint8Array(await data.arrayBuffer())) !== file.sha256
    )
      throw new PrivateOriginalConflict();
  };
}

export async function loopbackPrivateInvoiceWriter(
  url: string,
): Promise<PrivateInvoiceWriter> {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url))
    throw Error("Isolated storage fixture required");
  const origin = new URL(url).origin;
  const { createStorageAdmin } = await import("./supabase-admin");
  const client = createStorageAdmin(
    origin,
    "synthetic-worker-storage-token",
    (input, init) => {
      const target = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
      );
      if (target.origin !== origin)
        throw Error("Isolated storage fixture required");
      return fetch(input, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(2300),
      });
    },
  );
  return createPrivateInvoiceWriter(client.storage);
}
