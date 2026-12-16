import { getTableColumns, eq, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  businessRecords,
  customers,
  invoiceCorrectionAudits,
  invoiceNumberSequences,
  invoiceReopeningProposals,
  invoices,
  paymentReversals,
  payments,
  profiles,
  providerAccounts,
  users,
  workspaceAiSettings,
  workspaceMembers,
  workspaceSettings,
  workspaces,
} from "../../src/server/db/schema";
import type { WorkerEnv } from "../../src/server/modules/workers/config";
import {
  openWorkerDatabase,
  type WorkerTx,
} from "../../src/server/modules/workers/db";
import { fixtureFileFingerprint } from "../../src/server/modules/workers/invoice-files";
import {
  applySyntheticWhatsApp,
  parseSyntheticWhatsApp,
  retainedDisposition,
} from "../../src/server/modules/workers/fixture-mapping";
import {
  consentEvidence,
  fixtureInvoiceFiles,
  inbox,
  outbox,
  receipts,
  recipients,
  reminders,
  retainedQueue,
  suppressions,
  workspaceSuppressions,
} from "../../src/server/modules/workers/schema";
import { moneyString, moneyUnits } from "../../src/shared/schemas/exact-money";
import { applySyntheticCore } from "./import-synthetic-core";
import { planLegacyCoreSnapshot } from "./plan-legacy-core-snapshot";
import { verifyLegacyFileCopy } from "./plan-legacy-files";

type CorePlan = ReturnType<typeof planLegacyCoreSnapshot>;
type WhatsAppPlan = ReturnType<typeof parseSyntheticWhatsApp>;
type FileObject = { bytes: Buffer; sha256: string };
const fixedMoney = (value: unknown) => moneyString(moneyUnits(String(value)));

const transferSchema = z.strictObject({
  format: z.literal("synthetic-snapshot-transfer/v1"),
  core: z.unknown(),
  whatsapp: z.array(z.unknown()).min(1),
});

function compareRows<
  T extends PgTable,
  K extends keyof NoInfer<T>["$inferSelect"] & string,
>(
  tx: WorkerTx,
  label: string,
  table: T,
  ids: readonly K[],
  details: readonly K[],
  source: ReadonlyArray<Partial<Pick<NoInfer<T>["$inferSelect"], NoInfer<K>>>>,
  decimals: readonly K[] = [],
) {
  return async () => {
    const keys = [...ids, ...details];
    const columns = getTableColumns(table);
    const projection = Object.fromEntries(
      keys.map((key) => [key, columns[key]]),
    ) as Record<string, AnyPgColumn>;
    const candidate: PgTable = table;
    const stored = await tx.select(projection).from(candidate);
    const values = (row: Record<string, unknown>) =>
      keys.map((key) => {
        const value = row[key] ?? null;
        return value !== null && decimals.includes(key)
          ? fixedMoney(value)
          : value;
      });
    const order = (a: unknown[], b: unknown[]) =>
      JSON.stringify(a.slice(0, ids.length)).localeCompare(
        JSON.stringify(b.slice(0, ids.length)),
      );
    const actual = stored.map(values).sort(order);
    const expected = source.map(values).sort(order);
    if (!isDeepStrictEqual(actual, expected))
      throw Error(`Snapshot reconciliation failed for ${label}`);
    return {
      count: actual.length,
      ids: actual.map((row) => row.slice(0, ids.length)),
      ...(decimals.length
        ? {
            decimals: actual.map((row) => ({
              id: row.slice(0, ids.length),
              amounts: Object.fromEntries(
                decimals.map((column) => [column, row[keys.indexOf(column)]]),
              ),
            })),
          }
        : {}),
    };
  };
}

function coreChecks(tx: WorkerTx, plan: CorePlan) {
  return {
    users: compareRows(tx, "users", users, ["id"], [], plan.users),
    identities: compareRows(
      tx,
      "identities",
      providerAccounts,
      ["provider", "providerAccountId"],
      ["userId"],
      plan.accounts,
    ),
    workspaces: compareRows(
      tx,
      "workspaces",
      workspaces,
      ["id"],
      ["ownerId"],
      plan.workspaces,
    ),
    members: compareRows(
      tx,
      "members",
      workspaceMembers,
      ["workspaceId", "userId"],
      ["role"],
      plan.members,
    ),
    customers: compareRows(
      tx,
      "customers",
      customers,
      ["id"],
      ["workspaceId", "externalProvider", "externalCustomerId"],
      plan.customers,
    ),
    profiles: compareRows(
      tx,
      "profiles",
      profiles,
      ["userId"],
      [],
      plan.profiles,
    ),
    businessRecords: compareRows(
      tx,
      "business records",
      businessRecords,
      ["id"],
      ["workspaceId", "recordType"],
      plan.businessRecords,
    ),
    workspaceSettings: compareRows(
      tx,
      "workspace settings",
      workspaceSettings,
      ["workspaceId"],
      [],
      plan.workspaceSettings,
    ),
    workspaceAiSettings: compareRows(
      tx,
      "workspace AI settings",
      workspaceAiSettings,
      ["workspaceId"],
      [],
      plan.workspaceAiSettings,
    ),
    invoices: compareRows(
      tx,
      "invoices",
      invoices,
      ["id"],
      [
        "workspaceId",
        "ownerId",
        "customerId",
        "invoiceNumber",
        "currency",
        "amount",
        "amountPaid",
        "financialStatus",
        "followupState",
        "automationVersion",
        "lifecycleRiskVerified",
        "externalProvider",
        "externalInvoiceId",
      ],
      plan.invoices,
      ["amount", "amountPaid"],
    ),
    payments: compareRows(
      tx,
      "payments",
      payments,
      ["id"],
      [
        "workspaceId",
        "invoiceId",
        "amount",
        "externalProvider",
        "externalPaymentId",
      ],
      plan.payments,
      ["amount"],
    ),
    reversals: compareRows(
      tx,
      "reversals",
      paymentReversals,
      ["id"],
      ["workspaceId", "invoiceId", "paymentId", "proposalId", "amount"],
      plan.paymentReversals,
      ["amount"],
    ),
    sequences: compareRows(
      tx,
      "invoice number sequences",
      invoiceNumberSequences,
      ["workspaceId", "invoiceYear"],
      ["lastValue"],
      plan.invoiceNumberSequences,
    ),
    reopeningProposals: compareRows(
      tx,
      "reopening proposals",
      invoiceReopeningProposals,
      ["id"],
      [
        "workspaceId",
        "ownerId",
        "invoiceId",
        "amount",
        "currency",
        "paymentIds",
        "sourceMessageId",
        "decisionMessageId",
        "state",
      ],
      plan.invoiceReopeningProposals,
      ["amount"],
    ),
    correctionAudits: compareRows(
      tx,
      "correction audits",
      invoiceCorrectionAudits,
      ["id"],
      [
        "workspaceId",
        "ownerId",
        "invoiceId",
        "sourceKind",
        "sourceEventId",
        "values",
        "beforeSnapshot",
        "afterSnapshot",
      ],
      plan.invoiceCorrectionAudits,
    ),
  };
}

function whatsAppChecks(tx: WorkerTx, snapshots: WhatsAppPlan[]) {
  const bindings = snapshots.flatMap((snapshot) =>
    snapshot.bindings.map((row) => ({
      row,
      workspaceId: snapshot.workspace_id,
    })),
  );
  return {
    recipients: compareRows(
      tx,
      "recipients",
      recipients,
      ["id"],
      [
        "workspaceId",
        "fixturePhone",
        "ownerId",
        "customerId",
        "verificationId",
        "verifiedAt",
        "categories",
        "consentedAt",
        "revokedAt",
      ],
      bindings.map(({ row, workspaceId }) => ({
        id: row.id,
        workspaceId,
        fixturePhone: row.phone,
        ...(row.audience === "owner"
          ? {
              ownerId: row.verification.requested_by,
              verificationId: row.verification.id,
              verifiedAt: row.verification.verified_at,
              categories: ["customer_service" as const],
              consentedAt: row.verification.verified_at,
            }
          : {
              customerId: row.customer_id,
              categories: row.consent?.categories ?? [],
              consentedAt: row.consent?.consented_at,
              revokedAt: row.consent?.revoked_at,
            }),
      })),
    ),
    consent: compareRows(
      tx,
      "consent",
      consentEvidence,
      ["id"],
      [
        "workspaceId",
        "recipientId",
        "source",
        "categories",
        "textVersion",
        "consentedAt",
        "revokedAt",
        "revokedVia",
      ],
      bindings.flatMap(({ row, workspaceId }) =>
        row.audience === "customer" && row.consent
          ? [
              {
                id: row.consent.id,
                workspaceId,
                recipientId: row.id,
                source: row.consent.source,
                categories: row.consent.categories,
                textVersion: row.consent.consent_text_version,
                consentedAt: row.consent.consented_at,
                revokedAt: row.consent.revoked_at,
                revokedVia: row.consent.revoked_via,
              },
            ]
          : [],
      ),
    ),
    globalSuppressions: compareRows(
      tx,
      "global suppressions",
      suppressions,
      ["phone"],
      ["suppressedAt", "sourceMessageId"],
      snapshots.flatMap((snapshot) =>
        snapshot.global_suppressions.map((row) => ({
          phone: row.phone,
          suppressedAt: row.suppressed_at,
          sourceMessageId: row.source_message_id,
        })),
      ),
    ),
    workspaceSuppressions: compareRows(
      tx,
      "workspace suppressions",
      workspaceSuppressions,
      ["workspaceId", "phone"],
      ["suppressedAt", "sourceMessageId", "reason"],
      snapshots.flatMap((snapshot) =>
        snapshot.workspace_suppressions.map((row) => ({
          workspaceId: snapshot.workspace_id,
          phone: row.phone,
          suppressedAt: row.suppressed_at,
          sourceMessageId: row.source_message_id,
          reason: row.reason,
        })),
      ),
    ),
    queue: compareRows(
      tx,
      "retained queue",
      retainedQueue,
      ["workspaceId", "direction", "sourceId"],
      [
        "recipientId",
        "sourceState",
        "sourceKey",
        "providerMessageId",
        "disposition",
        "attempts",
        "createdAt",
        "nextAttemptAt",
      ],
      snapshots.flatMap((snapshot) =>
        snapshot.queue.map((row) => ({
          workspaceId: snapshot.workspace_id,
          sourceId: row.source_id,
          direction: row.direction,
          recipientId: row.recipient_id,
          sourceState: row.status,
          sourceKey:
            row.direction === "inbound"
              ? row.provider_message_id
              : row.idempotency_key,
          providerMessageId: row.provider_message_id,
          disposition: retainedDisposition(row),
          attempts: row.attempts,
          createdAt: row.created_at,
          nextAttemptAt: row.next_attempt_at,
        })),
      ),
    ),
    runnableInbox: compareRows(tx, "runnable inbox", inbox, ["id"], [], []),
    runnableOutbox: compareRows(tx, "runnable outbox", outbox, ["id"], [], []),
    deliveryReceipts: compareRows(
      tx,
      "delivery receipts",
      receipts,
      ["outboxId"],
      [],
      [],
    ),
    reminderOccurrences: compareRows(
      tx,
      "reminder occurrences",
      reminders,
      ["id"],
      [],
      [],
    ),
  };
}

function prepareFiles(
  plan: CorePlan,
  objects: ReadonlyMap<string, FileObject>,
) {
  if (objects.size !== plan.files.length)
    throw Error("Synthetic file inventory mismatch");
  return plan.files.map((file) => {
    const object = objects.get(file.sourcePath);
    if (!object || !Buffer.isBuffer(object.bytes))
      throw Error("Synthetic file inventory mismatch");
    const bytes = Buffer.from(object.bytes);
    const mimeType = file.original.mime_type;
    if (
      !mimeType ||
      !file.originalFileName.trim() ||
      file.originalFileName.length > 255 ||
      /[\\/\u0000-\u001f\u007f]/u.test(file.originalFileName)
    )
      throw Error("Unsafe synthetic original filename or type");
    const proof = fixtureFileFingerprint(mimeType, bytes);
    if (!proof || BigInt(proof.size) !== file.sizeBytes)
      throw Error("Synthetic source file type or size mismatch");
    if (proof.sha256 !== object.sha256)
      throw Error("Synthetic source file hash mismatch");
    const [ownerId] = file.destinationPath.split("/");
    return {
      file,
      row: {
        id: file.original.id,
        invoiceId: file.original.invoice_id,
        workspaceId: file.original.workspace_id,
        ownerId,
        path: file.destinationPath,
        originalFileName: file.originalFileName,
        mimeType,
        ...proof,
        bytes,
      },
      uploadedAt: new Date(file.original.created_at),
    };
  });
}

async function transferFiles(
  tx: WorkerTx,
  originals: ReturnType<typeof prepareFiles>,
) {
  if (originals.length)
    await tx
      .insert(fixtureInvoiceFiles)
      .values(originals.map(({ row }) => row));
  const stored = await tx
    .select({
      file: fixtureInvoiceFiles,
      invoice: {
        workspaceId: invoices.workspaceId,
        ownerId: invoices.ownerId,
        path: invoices.filePath,
        originalFileName: invoices.originalFileName,
        mimeType: invoices.mimeType,
        size: invoices.fileSize,
        status: invoices.status,
        uploadedAt: invoices.uploadedAt,
      },
    })
    .from(fixtureInvoiceFiles)
    .innerJoin(invoices, eq(invoices.id, fixtureInvoiceFiles.invoiceId));
  if (stored.length !== originals.length)
    throw Error("Snapshot file count mismatch");
  const byId = new Map(stored.map((entry) => [entry.file.id, entry]));
  return originals.map(({ file, row, uploadedAt }) => {
    const target = byId.get(row.id);
    if (!target) throw Error("Snapshot file ID mismatch");
    const { bytes, sha256, ...provenance } = row;
    const {
      bytes: copied,
      sha256: storedHash,
      ...storedProvenance
    } = target.file;
    const verified = verifyLegacyFileCopy(file, bytes, copied);
    const { workspaceId, ownerId, path, originalFileName, mimeType, size } =
      provenance;
    if (
      sha256 !== verified.sha256 ||
      storedHash !== sha256 ||
      !isDeepStrictEqual(storedProvenance, provenance) ||
      !isDeepStrictEqual(target.invoice, {
        workspaceId,
        ownerId,
        path,
        originalFileName,
        mimeType,
        size,
        status: "uploaded",
        uploadedAt,
      })
    )
      throw Error("Snapshot file provenance mismatch");
    return {
      id: row.id,
      invoiceId: row.invoiceId,
      sourcePath: file.sourcePath,
      destinationPath: row.path,
      sourceSha256: sha256,
      destinationSha256: verified.sha256,
      size,
    };
  });
}

// Single-transaction operator for an authored synthetic inventory. No source
// connection, object store, runnable queue, or real-entry release adapter.
export async function rehearseSyntheticTransfer(
  env: WorkerEnv,
  source: unknown,
  objects: ReadonlyMap<string, FileObject>,
) {
  const snapshot = transferSchema.parse(source);
  const core = planLegacyCoreSnapshot(snapshot.core);
  const whatsapp = snapshot.whatsapp.map(parseSyntheticWhatsApp);
  const workspaceIds = new Set(whatsapp.map((plan) => plan.workspace_id));
  if (
    whatsapp.length !== workspaceIds.size ||
    core.workspaces.length !== workspaceIds.size ||
    core.workspaces.some(({ id }) => !workspaceIds.has(id))
  )
    throw Error("Synthetic workspace inventory mismatch");
  const originals = prepareFiles(core, objects);
  const originalPointers = new Map(
    originals.map(({ row, uploadedAt }) => [
      row.invoiceId,
      {
        filePath: row.path,
        originalFileName: row.originalFileName,
        mimeType: row.mimeType,
        fileSize: row.size,
        status: "uploaded" as const,
        uploadedAt,
      },
    ]),
  );
  const { db, close } = openWorkerDatabase(env);
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`lock table public.users, worker_fixture.phone_suppressions in share row exclusive mode`,
      );
      const [destination] = await tx.execute<{ populated: boolean }>(
        sql`select exists (select 1 from ${users}) or exists (select 1 from ${suppressions}) as populated`,
      );
      if (destination.populated)
        throw Error("Synthetic transfer destination must be empty");
      await applySyntheticCore(tx, core, originalPointers);
      const files = await transferFiles(tx, originals);
      let held = 0;
      let terminal = 0;
      for (const plan of whatsapp) {
        const mapped = await applySyntheticWhatsApp(tx, plan);
        held += mapped.held;
        terminal += mapped.terminal;
      }
      const checks = {
        ...coreChecks(tx, core),
        ...whatsAppChecks(tx, whatsapp),
      };
      const tables: Record<
        string,
        Awaited<ReturnType<(typeof checks)[keyof typeof checks]>>
      > = {};
      for (const [label, check] of Object.entries(checks))
        tables[label] = await check();
      return { tables, files, queue: { held, terminal } };
    });
  } finally {
    await close();
  }
}
