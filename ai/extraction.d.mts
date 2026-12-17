export function extractInvoiceOffline(input: {
  bytes: Buffer;
  mimeType: string;
  deadlineAt?: number;
  signal?: AbortSignal;
  imageReview?: boolean;
}): Promise<unknown>;
