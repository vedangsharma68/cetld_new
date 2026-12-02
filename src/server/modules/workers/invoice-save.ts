import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { validateAssistantInvoice } from "../../../../ai/invoice-ops.mjs";
import type { OfflineInvoiceReview } from "../../../../ai/offline-invoice-review.mjs";
import { customers, invoices } from "@/server/db/schema";
import { invoiceFileExtension } from "@/shared/invoice-file-types";
import { moneyUnits, moneyString } from "@/shared/schemas/exact-money";
import type { WorkerTx } from "./db";
import type { fixtureSaveOptions } from "./config";
import { accountingFacts } from "./invoice-effects";
import {
  admitFixtureFrame,
  fixtureServiceReply,
  frameDigest,
} from "./delivery-frame";
import { fixtureFileFingerprint, fixtureFilePath } from "./invoice-files";
import {
  fixtureInvoiceFiles,
  inbox,
  invoiceEffects,
  mediaFixtures,
  outbox,
  receipts,
} from "./schema";

function approvedAmount(raw: unknown, validated: number | null) {
  if (validated === null) return null;
  if (typeof raw !== "string" && typeof raw !== "number")
    throw new Error("FIXTURE_SAVE_AMOUNT_INVALID");
  const units = moneyUnits(String(raw).trim());
  if (units !== moneyUnits(String(validated)))
    throw new Error("FIXTURE_SAVE_AMOUNT_INVALID");
  return moneyString(units);
}
const normalized = (value: typeof customers.name | string) =>
  sql`lower(regexp_replace(btrim(${value}), '[[:space:]]+', ' ', 'g'))`;

async function approvedFrame(
  tx: WorkerTx,
  scope: {
    workspaceId: string;
    recipientId: string;
    reviewId: string;
    phone: string;
  },
) {
  const [sent] = await tx
    .select({ frame: outbox.frame, digest: receipts.frameDigest })
    .from(outbox)
    .innerJoin(receipts, eq(receipts.outboxId, outbox.id))
    .where(
      and(
        eq(outbox.workspaceId, scope.workspaceId),
        eq(outbox.recipientId, scope.recipientId),
        eq(outbox.key, scope.reviewId),
        eq(outbox.kind, "reply"),
        eq(outbox.state, "sent"),
      ),
    )
    .for("share");
  if (!sent?.frame || sent.digest !== frameDigest(sent.frame)) return false;
  const replyScope = { ...scope, key: scope.reviewId };
  const current = await fixtureServiceReply(tx, replyScope);
  if (current?.frame !== sent.frame) return false;
  try {
    await admitFixtureFrame(tx, replyScope, scope.phone, sent.frame, "owner");
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "PRIVATE_PAYLOAD_BLOCKED"
    )
      return false;
    throw error;
  }
}

async function sourceFile(
  tx: WorkerTx,
  scope: {
    workspaceId: string;
    recipientId: string;
  },
  draft: OfflineInvoiceReview,
) {
  const document = draft.fixtureDocument;
  if (!document) return null;
  const [media] = await tx
    .select({ source: mediaFixtures, draft: inbox.invoiceReview })
    .from(inbox)
    .innerJoin(
      mediaFixtures,
      and(
        eq(inbox.workspaceId, mediaFixtures.workspaceId),
        eq(inbox.recipientId, mediaFixtures.recipientId),
        eq(inbox.mediaId, mediaFixtures.mediaId),
        eq(inbox.mediaType, mediaFixtures.mimeType),
      ),
    )
    .where(
      and(
        eq(inbox.workspaceId, scope.workspaceId),
        eq(inbox.recipientId, scope.recipientId),
        eq(inbox.id, draft.sourceMessageId),
        eq(inbox.kind, "invoice_review"),
        eq(inbox.state, "done"),
        eq(mediaFixtures.mediaId, document.mediaId),
        eq(mediaFixtures.mimeType, document.mimeType),
      ),
    )
    .for("share");
  const source = media?.source;
  if (
    !source ||
    media.draft?.fixtureDocument?.sha256 !== document.sha256 ||
    source.originalFileName !== document.originalFileName
  )
    return null;
  const fingerprint = fixtureFileFingerprint(source.mimeType, source.bytes);
  if (
    !fingerprint ||
    fingerprint.sha256 !== document.sha256 ||
    fingerprint.size !== document.size
  )
    return null;
  const originalFileName =
    source.originalFileName ??
    `original${invoiceFileExtension(source.mimeType)}`;
  if (
    !originalFileName.trim() ||
    originalFileName.length > 255 ||
    /[\\/\u0000-\u001f\u007f]/u.test(originalFileName)
  )
    return null;
  return {
    ...fingerprint,
    originalFileName,
    mimeType: source.mimeType,
    bytes: source.bytes,
  };
}

// Caller holds the current owner binding and approved review turn. This
// function shares the confirmation transaction with the file and outbox row.
export async function saveFixtureInvoice(
  tx: WorkerTx,
  scope: {
    workspaceId: string;
    recipientId: string;
    ownerId: string;
    reviewId: string;
    phone: string;
  },
  draft: OfflineInvoiceReview,
  effects: Pick<
    ReturnType<typeof fixtureSaveOptions>,
    "privateBucket" | "accounting" | "accountingBinding"
  >,
) {
  let approved: ReturnType<typeof validateAssistantInvoice>;
  let amount: string;
  try {
    approved = validateAssistantInvoice(draft.invoice);
    const total = approvedAmount(draft.invoice.total, approved.total);
    if (total === null) throw new Error("FIXTURE_SAVE_AMOUNT_INVALID");
    amount = total;
    approvedAmount(draft.invoice.subtotal, approved.subtotal);
    approvedAmount(draft.invoice.tax, approved.tax);
    approvedAmount(draft.invoice.outstanding, approved.outstanding);
  } catch {
    return { error: "FIXTURE_SAVE_INVOICE_INVALID" } as const;
  }
  if (
    approved.direction !== "receivable" ||
    approved.alreadyPaid ||
    approved.invoiceNumber.toUpperCase() === "AUTO"
  )
    return { error: "FIXTURE_SAVE_ACCOUNTING_REVIEW" } as const;
  if (!(await approvedFrame(tx, scope)))
    return { error: "FIXTURE_SAVE_PRIVACY_UNVERIFIED" } as const;
  const file = await sourceFile(tx, scope, draft);
  if (!file) return { error: "FIXTURE_SAVE_FILE_UNVERIFIED" } as const;

  // Coordinate with the app's invoice numbering lock. A printed or previously
  // approved number cannot silently overwrite or duplicate an invoice.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${scope.workspaceId},92741))`,
  );
  const matching = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, scope.workspaceId),
        sql`${normalized(customers.name)} = ${normalized(approved.clientName)}`,
        approved.clientPhone
          ? eq(customers.phone, approved.clientPhone)
          : undefined,
        approved.clientEmail
          ? sql`lower(${customers.email}) = lower(${approved.clientEmail})`
          : undefined,
      ),
    )
    .limit(2)
    .for("share");
  if (matching.length !== 1)
    return { error: "FIXTURE_SAVE_CUSTOMER_UNRESOLVED" } as const;
  const customer = matching[0];
  if (customer.externalProvider || customer.externalCustomerId)
    return { error: "FIXTURE_SAVE_ACCOUNTING_REVIEW" } as const;

  const rawPrinted = draft.printedEvidence?.invoiceNumber?.value;
  const printed = typeof rawPrinted === "string" ? rawPrinted : null;
  const numbers = [approved.invoiceNumber, printed].filter((v): v is string =>
    Boolean(v),
  );
  const [duplicate] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, scope.workspaceId),
        sql`exists (select 1 from unnest(${sql`array[${sql.join(
          numbers.map((n) => sql`${n}`),
          sql`, `,
        )}]::text[]`}) as reviewed(number)
      where lower(reviewed.number) in (lower(${invoices.invoiceNumber}), lower(${invoices.metadata}->>'printed_invoice_number'), lower(${invoices.metadata}->>'source_invoice_number')))`,
      ),
    )
    .limit(1);
  const [duplicateFile] = await tx
    .select({ id: fixtureInvoiceFiles.id })
    .from(fixtureInvoiceFiles)
    .where(
      and(
        eq(fixtureInvoiceFiles.workspaceId, scope.workspaceId),
        eq(fixtureInvoiceFiles.sha256, file.sha256),
      ),
    )
    .limit(1);
  if (duplicate || duplicateFile)
    return { error: "FIXTURE_SAVE_ALREADY_EXISTS" } as const;

  const invoiceId = randomUUID();
  const path = fixtureFilePath(scope.ownerId, invoiceId, file.mimeType);
  const [saved] = await tx
    .insert(invoices)
    .values({
      id: invoiceId,
      workspaceId: scope.workspaceId,
      ownerId: scope.ownerId,
      customerId: customer.id,
      invoiceNumber: approved.invoiceNumber,
      issueDate: approved.invoiceDate,
      dueDate: approved.dueDate,
      currency: approved.currency,
      amount,
      amountPaid: "0.00",
      notes: approved.notes,
      status: effects.privateBucket ? "pending_upload" : "uploaded",
      filePath: effects.privateBucket ? null : path,
      fileSize: effects.privateBucket ? null : file.size,
      mimeType: effects.privateBucket ? null : file.mimeType,
      originalFileName: effects.privateBucket ? null : file.originalFileName,
      uploadedAt: effects.privateBucket ? null : sql`clock_timestamp()`,
      financialStatus: "draft",
      followupState: "paused",
      lifecycleRiskVerified: true,
      metadata: {
        invoice_direction: "receivable",
        printed_invoice_number: printed,
        source_invoice_number: approved.invoiceNumber,
        subtotal: approved.subtotal,
        tax: approved.tax,
        line_items: approved.lineItems,
        ...(effects.privateBucket
          ? { worker_private_original_pending: true }
          : {}),
      },
    })
    .returning();
  await tx.insert(fixtureInvoiceFiles).values({
    workspaceId: scope.workspaceId,
    invoiceId,
    ownerId: scope.ownerId,
    path,
    ...file,
  });
  if (effects.privateBucket)
    await tx.insert(invoiceEffects).values({
      workspaceId: scope.workspaceId,
      recipientId: scope.recipientId,
      invoiceId,
      kind: "private_bucket",
      state: "pending",
      expectedFacts: file.sha256,
    });
  if (effects.accounting)
    await tx.insert(invoiceEffects).values({
      workspaceId: scope.workspaceId,
      recipientId: scope.recipientId,
      invoiceId,
      kind: "accounting",
      state: "awaiting_approval",
      expectedFacts: accountingFacts(saved, customer),
      accountingBinding:
        effects.accountingBinding?.workspaceId === scope.workspaceId
          ? effects.accountingBinding
          : null,
    });
  return { error: null, invoiceId } as const;
}
