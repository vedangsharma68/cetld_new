import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { invoices, workspaceMembers } from "@/server/db/schema";
import {
  invoiceFileExtension,
  invoiceFileSignatureMatches,
} from "@/shared/invoice-file-types";
import { openWorkerDatabase } from "./db";
import type { WorkerEnv } from "./config";
import { fixtureInvoiceFiles } from "./schema";

export function fixtureFileFingerprint(mimeType: string, bytes: Buffer) {
  if (
    !invoiceFileExtension(mimeType) ||
    !invoiceFileSignatureMatches(mimeType, bytes) ||
    bytes.length < 1 ||
    bytes.length > 10485760
  )
    return null;
  return {
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function fixtureFilePath(
  ownerId: string,
  invoiceId: string,
  mimeType: string,
) {
  const extension = invoiceFileExtension(mimeType);
  if (!extension) throw new Error("FIXTURE_FILE_TYPE_UNSUPPORTED");
  return `${ownerId}/${invoiceId}${extension}`;
}

// The fixture read applies the candidate invoice's current membership and
// file binding. This ledger has no hosted-storage or public-URL adapter.
export async function readFixtureInvoiceFile(
  env: WorkerEnv,
  scope: {
    userId: string;
    workspaceId: string;
    invoiceId: string;
  },
) {
  const { db, close } = openWorkerDatabase(env);
  try {
    const [row] = await db
      .select({ file: fixtureInvoiceFiles })
      .from(fixtureInvoiceFiles)
      .innerJoin(
        invoices,
        and(
          eq(invoices.workspaceId, fixtureInvoiceFiles.workspaceId),
          eq(invoices.id, fixtureInvoiceFiles.invoiceId),
          eq(invoices.ownerId, fixtureInvoiceFiles.ownerId),
          eq(invoices.filePath, fixtureInvoiceFiles.path),
          eq(invoices.fileSize, fixtureInvoiceFiles.size),
          eq(invoices.mimeType, fixtureInvoiceFiles.mimeType),
          eq(invoices.originalFileName, fixtureInvoiceFiles.originalFileName),
        ),
      )
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, invoices.workspaceId),
          eq(workspaceMembers.userId, scope.userId),
        ),
      )
      .where(
        and(
          eq(invoices.workspaceId, scope.workspaceId),
          eq(invoices.id, scope.invoiceId),
          eq(invoices.status, "uploaded"),
          isNull(invoices.deletedAt),
        ),
      );
    if (!row) return null;
    const proof = fixtureFileFingerprint(row.file.mimeType, row.file.bytes);
    return proof?.sha256 === row.file.sha256 && proof.size === row.file.size
      ? row.file
      : null;
  } finally {
    await close();
  }
}
