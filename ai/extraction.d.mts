export function extractInvoiceOffline(input: {
  bytes: Buffer;
  mimeType: string;
  deadlineAt?: number;
}): Promise<unknown>;
