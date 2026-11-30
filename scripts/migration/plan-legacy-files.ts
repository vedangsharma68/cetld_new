import { createHash } from "node:crypto";
import { z } from "zod";
import { invoiceFileExtension } from "../../src/shared/invoice-file-types";
const instant = z.string().datetime({ offset: true });
const file = z
  .object({
    id: z.uuid(),
    workspace_id: z.uuid(),
    invoice_id: z.uuid(),
    storage_path: z.string().min(1),
    file_name: z.string().min(1),
    mime_type: z.string().nullable(),
    size_bytes: z
      .string()
      .regex(/^[0-9]+$/)
      .nullable(),
    created_at: instant,
    updated_at: instant,
  })
  .strict();
// No storage writes or file downloads. Actual bytes, PDF signature and object
// inventory must be verified by a separately reviewed copying operator.
export function planLegacyFiles(
  snapshot: unknown,
  invoices: Map<string, { workspaceId: string; ownerId: string }>,
) {
  const source = z.object({ invoice_files: z.array(file) }).parse(snapshot);
  const ids = new Set<string>(),
    invoiceIds = new Set<string>(),
    paths = new Set<string>();
  return source.invoice_files.map((f) => {
    const invoice = invoices.get(f.invoice_id);
    if (!invoice || invoice.workspaceId !== f.workspace_id || ids.has(f.id))
      throw Error("Duplicate or orphan invoice file");
    ids.add(f.id);
    // Candidate supports one stored original per invoice. Never choose a primary file or
    // silently drop extra originals to fit that model.
    if (invoiceIds.has(f.invoice_id))
      throw Error(
        "Multiple original files need explicit preservation before import",
      );
    invoiceIds.add(f.invoice_id);
    if (paths.has(f.storage_path))
      throw Error(
        "Shared original object needs explicit preservation before import",
      );
    paths.add(f.storage_path);
    if (
      f.storage_path.startsWith("/") ||
      f.storage_path.includes("\\") ||
      f.storage_path.split("/").some((p) => ["", ".", ".."].includes(p)) ||
      /[\u0000-\u001f\u007f:%?#]/.test(f.storage_path)
    )
      throw Error("Unsafe or ambiguous original storage path");
    const extension = invoiceFileExtension(f.mime_type);
    if (
      extension === null ||
      f.size_bytes === null ||
      BigInt(f.size_bytes) <= 0n ||
      BigInt(f.size_bytes) > 10485760n
    )
      throw Error(
        "Original file needs explicit type/size preservation before import",
      );
    return {
      original: { ...f },
      sourcePath: f.storage_path,
      destinationPath: invoice.ownerId + "/" + f.invoice_id + extension,
      sizeBytes: BigInt(f.size_bytes),
      originalFileName: f.file_name,
      requiresByteVerification: true as const,
    };
  });
}

// A future copy operator must call this with the respective object bytes.
// Compare bytes independently of filename, declared type and storage metadata.
export function verifyLegacyFileCopy(
  plan: ReturnType<typeof planLegacyFiles>[number],
  source: Buffer,
  destination: Buffer,
) {
  if (
    BigInt(source.length) !== plan.sizeBytes ||
    BigInt(destination.length) !== plan.sizeBytes
  )
    throw Error("Original or copied object size does not match the plan");
  const mime = plan.original.mime_type;
  const validSignature =
    mime === "application/pdf"
      ? source.subarray(0, 5).equals(Buffer.from("%PDF-"))
      : mime === "image/jpeg"
        ? source.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : mime === "image/png" &&
          source
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (!validSignature)
    throw Error("Original bytes do not match the declared media type");
  const sha256 = createHash("sha256").update(source).digest("hex");
  if (sha256 !== createHash("sha256").update(destination).digest("hex"))
    throw Error("Copied object differs from the original");
  return { sha256 };
}
