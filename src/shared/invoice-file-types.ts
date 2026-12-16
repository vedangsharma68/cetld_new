export function invoiceFileExtension(mimeType: string | null) {
  switch (mimeType) {
    case "application/pdf":
      return ".pdf";
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    default:
      return null;
  }
}

export function webInvoiceFileExtension(mimeType: string | null) {
  return mimeType === "image/webp" ? ".webp" : invoiceFileExtension(mimeType);
}

const signatures: Record<string, readonly number[]> = {
  "application/pdf": [37, 80, 68, 70, 45],
  "image/jpeg": [255, 216, 255],
  "image/png": [137, 80, 78, 71, 13, 10, 26, 10],
  "image/webp": [82, 73, 70, 70],
};

export function invoiceFileSignatureMatches(
  mimeType: string | null,
  bytes: Uint8Array,
) {
  const signature = mimeType ? signatures[mimeType] : undefined;
  return (
    Boolean(signature?.every((value, index) => bytes[index] === value)) &&
    (mimeType !== "image/webp" ||
      String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP")
  );
}
