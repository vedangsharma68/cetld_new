export function extractInvoiceOffline(input: {
  bytes: Buffer;
  mimeType: string;
  deadlineAt?: number;
  signal?: AbortSignal;
}): Promise<unknown>;
