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

const signatures: Record<string, readonly number[]> = {
  "application/pdf": [37, 80, 68, 70, 45],
  "image/jpeg": [255, 216, 255],
  "image/png": [137, 80, 78, 71, 13, 10, 26, 10],
};

export function invoiceFileSignatureMatches(
  mimeType: string | null,
  bytes: Uint8Array,
) {
  const signature = mimeType ? signatures[mimeType] : undefined;
  return Boolean(signature?.every((value, index) => bytes[index] === value));
}
