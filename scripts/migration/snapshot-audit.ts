import { z } from "zod";
import { expectedLegacyTables } from "./expected-legacy-tables";
import { legacySnapshotTablePlan } from "./legacy-snapshot-inventory";
import {
  connectionIdentity,
  proofAlgorithm,
  proofSchema,
  readTableNames,
  readTableProofs,
  sha256,
  sha256String,
  SnapshotAuditError,
  withReadOnlySnapshot,
} from "./snapshot-audit-core";
import {
  comparableLegacyTables,
  projectionNames,
  readComparableProofs,
} from "./snapshot-audit-projections";
import {
  candidateBucket,
  candidateStorageSnapshot,
  hashBucketObjects,
  legacyBuckets,
  legacyStorageSnapshot,
  storageReader,
  storageSummary,
  summarizeBuckets,
} from "./snapshot-audit-storage";

const tableProof = proofSchema.extend({
  schema: z.string(),
  table: z.string(),
  columnsSha256: sha256String,
});
const storageProof = z.strictObject({
  buckets: z.array(
    z.strictObject({
      name: z.string(),
      public: z.boolean().nullable(),
      settingsSha256: sha256String.nullable(),
      catalog: proofSchema,
      bytes: proofSchema.nullable(),
    }),
  ),
  originals: z.strictObject({
    metadata: proofSchema,
    fileIds: proofSchema.nullable(),
    bytes: proofSchema.nullable(),
  }),
  holds: z.record(z.string(), z.number().int().nonnegative()),
});
const legacyReportSchema = z.strictObject({
  format: z.literal("cetld-legacy-read-only-inventory/v1"),
  algorithm: z.literal(proofAlgorithm),
  source: sha256String,
  capturedAt: z.iso.datetime(),
  schemaSha256: sha256String,
  tables: z.array(tableProof),
  projections: z.record(z.string(), proofSchema.nullable()),
  storage: storageProof,
  drift: z.strictObject({
    missing: z.array(z.string()),
    unexpected: z.array(z.string()),
  }),
});
export type LegacyAudit = z.infer<typeof legacyReportSchema>;
type AuditOptions = {
  storage?: Parameters<typeof storageReader>[1];
  fetch?: typeof fetch;
};
type Identity = ReturnType<typeof connectionIdentity>;

function legacyDrift(tables: LegacyAudit["tables"]) {
  const baseline = new Set<string>(expectedLegacyTables);
  const actual = new Set(tables.map((t) => `${t.schema}.${t.table}`));
  if (actual.size !== tables.length)
    throw new SnapshotAuditError("Duplicate legacy table proof");
  return {
    missing: [...baseline].filter((t) => !actual.has(t)).sort(),
    unexpected: [...actual].filter((t) => !baseline.has(t)).sort(),
  };
}

function columnProof(tables: LegacyAudit["tables"]) {
  return sha256(
    JSON.stringify(
      tables
        .map((t) => JSON.stringify([t.schema, t.table, t.columnsSha256]))
        .sort(),
    ),
  );
}

async function auditStorage(
  identity: Identity,
  initial: Awaited<ReturnType<typeof legacyStorageSnapshot>>,
  read: typeof legacyStorageSnapshot,
  options: AuditOptions,
) {
  const reader = storageReader(identity, options.storage, options.fetch);
  if (!reader) return storageSummary(initial, null);
  const { digests, failures } = await hashBucketObjects(
    initial.catalog,
    reader,
  );
  const after = await withReadOnlySnapshot(identity, read);
  const stable = (snapshot: typeof initial) =>
    JSON.stringify({
      buckets: summarizeBuckets(snapshot.catalog, null),
      metadata: snapshot.metadata,
      fileIds: snapshot.fileIds,
      holds: snapshot.holds,
    });
  if (stable(initial) !== stable(after))
    throw new SnapshotAuditError(
      "Storage catalog or file references changed during byte reads; repeat from a stable snapshot",
    );
  return storageSummary(initial, digests, failures);
}

export async function collectLegacyAudit(
  dsn: string,
  options: AuditOptions = {},
): Promise<LegacyAudit> {
  const identity = connectionIdentity(dsn);
  // Validate any external origin before opening the source database connection.
  storageReader(identity, options.storage, options.fetch);
  const snapshot = await withReadOnlySnapshot(identity, async (tx) => {
    const [time] = await tx<{ captured: Date }[]>`
      select transaction_timestamp() as captured`;
    const names = await readTableNames(tx, "legacy");
    const tables = await readTableProofs(tx, names);
    const projections = await readComparableProofs(tx, "legacy", names);
    const storage = await legacyStorageSnapshot(tx);
    return {
      tables,
      projections,
      storage,
      capturedAt: time.captured.toISOString(),
    };
  });
  const storage = await auditStorage(
    identity,
    snapshot.storage,
    legacyStorageSnapshot,
    options,
  );
  return legacyReportSchema.parse({
    format: "cetld-legacy-read-only-inventory/v1",
    algorithm: proofAlgorithm,
    source: identity.fingerprint,
    capturedAt: snapshot.capturedAt,
    schemaSha256: columnProof(snapshot.tables),
    tables: snapshot.tables,
    projections: snapshot.projections,
    drift: legacyDrift(snapshot.tables),
    storage,
  });
}

function readLegacyAudit(input: unknown) {
  const parsed = legacyReportSchema.safeParse(input);
  if (!parsed.success)
    throw new SnapshotAuditError("Invalid legacy inventory report format");
  const report = parsed.data;
  const names = report.storage.buckets.map((bucket) => bucket.name);
  if (
    new Set(names).size !== names.length ||
    columnProof(report.tables) !== report.schemaSha256 ||
    JSON.stringify(legacyDrift(report.tables)) !==
      JSON.stringify(report.drift) ||
    JSON.stringify(Object.keys(report.projections).sort()) !==
      JSON.stringify(projectionNames)
  )
    throw new SnapshotAuditError(
      "Legacy inventory report has inconsistent proof indexes",
    );
  return report;
}

type Comparison = {
  scope: string;
  source: z.infer<typeof proofSchema> | null;
  candidate: z.infer<typeof proofSchema> | null;
  status: "matched" | "mismatch" | "unverified";
};
function compare(
  scope: string,
  source: Comparison["source"],
  candidate: Comparison["candidate"],
): Comparison {
  return {
    scope,
    source,
    candidate,
    status:
      source && candidate
        ? source.count === candidate.count && source.sha256 === candidate.sha256
          ? "matched"
          : "mismatch"
        : "unverified",
  };
}

export async function reconcileCandidateAudit(
  input: unknown,
  dsn: string,
  project: string,
  options: AuditOptions = {},
) {
  const source = readLegacyAudit(input);
  const identity = connectionIdentity(dsn, project);
  if (identity.fingerprint === source.source)
    throw new SnapshotAuditError(
      "Source and throwaway candidate resolve to the same database identity",
    );
  storageReader(identity, options.storage, options.fetch);
  const result = await withReadOnlySnapshot(identity, async (tx) => {
    const names = await readTableNames(tx, "candidate");
    const tables = await readTableProofs(tx, names);
    const projections = await readComparableProofs(tx, "candidate", names);
    const storage = await candidateStorageSnapshot(tx);
    return { tables, projections, storage };
  });
  const target = await auditStorage(
    identity,
    result.storage,
    candidateStorageSnapshot,
    options,
  );
  const comparisons = projectionNames.map((name) =>
    compare(name, source.projections[name], result.projections[name]),
  );
  const files = source.storage.originals;
  comparisons.push(
    compare(
      "original-file-metadata",
      files.metadata,
      target.originals.metadata,
    ),
  );
  comparisons.push(
    compare("original-file-bytes", files.bytes, target.originals.bytes),
  );
  if (
    files.fileIds?.count !== "0" ||
    (target.originals.fileIds && target.originals.fileIds.count !== "0")
  ) {
    comparisons.push(
      compare(
        "legacy-invoice-file-ids",
        files.fileIds,
        target.originals.fileIds,
      ),
    );
  }
  const heldTables = source.tables
    .filter((t) => {
      const key = `${t.schema}.${t.table}`;
      return (
        !comparableLegacyTables.has(key) &&
        key !== "public.invoice_files" &&
        t.count !== "0"
      );
    })
    .map((t) => {
      const table =
        `${t.schema}.${t.table}` as keyof typeof legacySnapshotTablePlan;
      return {
        table,
        count: t.count,
        sha256: t.sha256,
        disposition: legacySnapshotTablePlan[table] ?? "unexpected-table",
      };
    });
  const bucketIssues = [
    ...legacyBuckets
      .filter(
        (name) =>
          source.storage.buckets.find((b) => b.name === name)?.public !== false,
      )
      .map((name) => `legacy-bucket-private:${name}`),
    ...source.storage.buckets
      .filter((b) => !legacyBuckets.some((name) => name === b.name))
      .map((b) => `unexpected-legacy-bucket:${b.name}`),
    ...(target.buckets.find((b) => b.name === candidateBucket)?.public !== false
      ? ["candidate-invoice-bucket-private"]
      : []),
  ];
  const ok =
    comparisons.every((c) => c.status === "matched") &&
    heldTables.length === 0 &&
    bucketIssues.length === 0 &&
    source.drift.missing.length === 0 &&
    source.drift.unexpected.length === 0 &&
    [source.storage.holds, target.holds].every((holds) =>
      Object.values(holds).every((count) => count === 0),
    );
  return {
    format: "cetld-candidate-reconciliation/v1",
    sourceSchemaSha256: source.schemaSha256,
    comparedAt: new Date().toISOString(),
    status: ok ? "matched" : "attention-required",
    comparisons,
    heldTables,
    bucketIssues,
    legacyDrift: source.drift,
    sourceFileHolds: source.storage.holds,
    candidateFileHolds: target.holds,
    candidateTables: result.tables,
    sourceBuckets: source.storage.buckets,
    candidateBuckets: target.buckets,
    realImportAllowed: false as const,
  };
}
