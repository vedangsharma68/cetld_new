import "server-only";
import { getEnv } from "@/env";
import { supabaseAdmin } from "./supabase-admin";
import {
  webInvoiceFileExtension,
  invoiceFileSignatureMatches,
} from "@/shared/invoice-file-types";
import {
  StorageError,
  UnsupportedMediaError,
  PayloadTooLargeError,
  ConflictError,
} from "./errors";
const bucket = () =>
  supabaseAdmin.storage.from(getEnv().SUPABASE_INVOICE_BUCKET);
export async function checkStorage(): Promise<void> {
  const { error } = await bucket().list("", { limit: 1 });
  if (error) throw new StorageError();
}
export async function createUploadUrl(
  ownerId: string,
  invoiceId: string,
  mimeType = "application/pdf",
) {
  const extension = webInvoiceFileExtension(mimeType);
  if (!extension) throw new UnsupportedMediaError();
  const path = `${ownerId}/${invoiceId}${extension}`;
  const { data, error } = await bucket().createSignedUploadUrl(path, {
    upsert: false,
  });
  if (error || !data) throw new StorageError();
  return { signedUrl: data.signedUrl, token: data.token, path };
}
export async function createDownloadUrl(path: string) {
  const { data, error } = await bucket().createSignedUrl(path, 60);
  if (error || !data) throw new StorageError();
  return { url: data.signedUrl, expiresIn: 60 };
}
export async function deleteFile(path: string): Promise<void> {
  const { error } = await bucket().remove([path]);
  if (error) throw new StorageError();
}

export async function inspectInvoiceFile(
  path: string,
  expectedSize: number,
  mimeType = "application/pdf",
) {
  const { data, error } = await bucket().info(path);
  if (error || !data) throw new StorageError();
  const metadata = data as unknown as {
    size?: number;
    contentType?: string;
    metadata?: { size?: number; mimetype?: string };
  };
  const size = metadata.size ?? metadata.metadata?.size;
  const type = metadata.contentType ?? metadata.metadata?.mimetype;
  if (typeof size !== "number" || size <= 0 || size > 10485760)
    throw new PayloadTooLargeError(10);
  if (size !== expectedSize)
    throw new ConflictError(
      "FILE_SIZE_MISMATCH",
      "Uploaded file size does not match",
    );
  if (type !== mimeType)
    throw new UnsupportedMediaError("The uploaded file type does not match");
  const signed = await createDownloadUrl(path);
  let response: Response;
  const signatureSize = mimeType === "application/pdf" ? 5 : 12;
  try {
    response = await fetch(signed.url, {
      headers: { Range: `bytes=0-${signatureSize - 1}` },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new StorageError();
  }
  if (!response.ok || !response.body) throw new StorageError();
  const reader = response.body.getReader();
  const prefix: number[] = [];
  try {
    while (prefix.length < signatureSize) {
      const part = await reader.read();
      if (part.done) break;
      prefix.push(...part.value.slice(0, signatureSize - prefix.length));
    }
  } finally {
    await reader.cancel();
  }
  if (!invoiceFileSignatureMatches(mimeType, Uint8Array.from(prefix)))
    throw new UnsupportedMediaError(
      "The uploaded file does not match its file type",
    );
}
