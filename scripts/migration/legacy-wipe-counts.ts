import { z } from "zod";
import { expectedLegacyTables } from "./expected-legacy-tables";
import {
  connectionIdentity,
  countString,
  sha256String,
  SnapshotAuditError,
  withReadOnlySnapshot,
} from "./snapshot-audit-core";

const legacyTables = new Set<string>(expectedLegacyTables);
const legacyBuckets = ["invoice-files", "whatsapp-delivery-private"];
const managedData = new Set([
  "auth.audit_log_entries",
  "auth.flow_state",
  "auth.identities",
  "auth.mfa_amr_claims",
  "auth.mfa_challenges",
  "auth.mfa_factors",
  "auth.oauth_authorizations",
  "auth.oauth_client_states",
  "auth.oauth_consents",
  "auth.one_time_tokens",
  "auth.refresh_tokens",
  "auth.saml_relay_states",
  "auth.sessions",
  "auth.users",
  "auth.webauthn_challenges",
  "auth.webauthn_credentials",
  "storage.objects",
  "storage.prefixes",
  "storage.s3_multipart_uploads",
  "storage.s3_multipart_uploads_parts",
]);
const serviceMetadata = new Set([
  "auth.instances",
  "auth.oauth_clients",
  "auth.saml_providers",
  "auth.schema_migrations",
  "auth.sso_domains",
  "auth.sso_providers",
  "storage.buckets",
  "storage.migrations",
]);
const countedTable = z.strictObject({
  name: z.string(),
  count: countString.nullable(),
  disposition: z.enum(["clear", "service-metadata", "review"]),
});
const countedBucket = z.strictObject({
  name: z.string(),
  count: countString,
  public: z.boolean(),
});
const captureSchema = z.strictObject({
  format: z.literal("cetld-legacy-wipe-counts/v1"),
  source: sha256String,
  capturedAt: z.iso.datetime(),
  tables: z.array(countedTable),
  buckets: z.array(countedBucket),
  otherSchemas: z.array(z.string()),
});
export type WipeCounts = z.infer<typeof captureSchema>;

function disposition(
  name: string,
): WipeCounts["tables"][number]["disposition"] {
  if (legacyTables.has(name) || managedData.has(name)) return "clear";
  return serviceMetadata.has(name) ? "service-metadata" : "review";
}

export async function readWipeCounts(
  dsn: string,
  project: string,
): Promise<WipeCounts> {
  const identity = connectionIdentity(dsn);
  const local =
    identity.loopback &&
    project === "loopback" &&
    identity.url.pathname === "/cetld_legacy_wipe_test";
  const hosted =
    !identity.loopback &&
    /^[a-z0-9]{20}$/.test(project) &&
    identity.projectRef === project;
  if (!local && !hosted)
    throw new SnapshotAuditError(
      "Database does not match the explicit legacy project",
    );

  return withReadOnlySnapshot(identity, async (tx) => {
    const names = await tx<
      { schema: string; table: string; partitioned: boolean; remote: boolean }[]
    >`
      select n.nspname as schema, c.relname as table, c.relkind='p' as partitioned,
        c.relkind='f' or (c.relkind='p' and exists (
          select 1 from pg_partition_tree(c.oid) t join pg_class p on p.oid=t.relid
          where p.relkind='f'
        )) as remote
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r','p','f','m') and not c.relispartition
        and n.nspname in ('app','public','auth','storage')
      order by n.nspname collate "C", c.relname collate "C"`;
    const tables = [];
    for (const { schema, table, partitioned, remote } of names) {
      const name = `${schema}.${table}`;
      if (remote) {
        tables.push({ name, count: null, disposition: "review" });
        continue;
      }
      const relation = tx`${tx(schema)}.${tx(table)}`;
      const [row] = await tx<{ count: string }[]>`
        select count(*)::text as count from ${partitioned ? relation : tx`only ${relation}`}`;
      tables.push({ name, count: row.count, disposition: disposition(name) });
    }
    if (
      tables.some(
        (row) =>
          row.count === null &&
          (row.name === "storage.buckets" || row.name === "storage.objects"),
      )
    )
      throw new SnapshotAuditError("Storage catalog must be readable locally");
    const buckets = await tx<WipeCounts["buckets"]>`
      select b.id as name,b.public,count(o.id)::text as count
      from only storage.buckets b left join only storage.objects o on o.bucket_id=b.id
      group by b.id,b.public order by b.id collate "C"`;
    const otherSchemas = await tx<{ name: string }[]>`
      select distinct n.nspname as name from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r','p','f','m') and n.nspname not in ('app','public','auth','storage','information_schema')
        and n.nspname !~ '^pg_' order by n.nspname`;
    return captureSchema.parse({
      format: "cetld-legacy-wipe-counts/v1",
      source: identity.fingerprint,
      capturedAt: new Date().toISOString(),
      tables,
      buckets,
      otherSchemas: otherSchemas.map((row) => row.name),
    });
  });
}

export function summarizeWipeCounts(counts: WipeCounts) {
  const names = new Set(counts.tables.map((row) => row.name));
  const buckets = new Set(counts.buckets.map((row) => row.name));
  const tableCount = counts.tables.find(
    (row) => row.name === "storage.objects",
  )?.count;
  const bucketCount = counts.buckets.reduce(
    (total, row) => total + BigInt(row.count),
    0n,
  );
  return {
    missingTables: expectedLegacyTables.filter((name) => !names.has(name)),
    unreviewedTables: counts.tables
      .filter((row) => row.disposition === "review")
      .map((row) => row.name),
    missingBuckets: legacyBuckets.filter((name) => !buckets.has(name)),
    unreviewedBuckets: counts.buckets
      .filter((row) => !legacyBuckets.includes(row.name) || row.public)
      .map((row) => row.name),
    storageCountsDisagree: tableCount !== bucketCount.toString(),
    otherSchemas: counts.otherSchemas,
  };
}

export function compareWipeCounts(input: unknown, after: WipeCounts) {
  const parsed = z.object({ counts: captureSchema }).safeParse(input);
  if (!parsed.success)
    throw new SnapshotAuditError("Invalid before-wipe count report");
  const before = parsed.data.counts;
  if (before.source !== after.source)
    throw new SnapshotAuditError(
      "Before and after refer to different databases",
    );
  if (Date.parse(before.capturedAt) > Date.parse(after.capturedAt))
    throw new SnapshotAuditError(
      "Before-wipe report is newer than the current capture",
    );

  const previous = new Map(before.tables.map((row) => [row.name, row]));
  const current = new Map(after.tables.map((row) => [row.name, row]));
  const oldBuckets = new Map(before.buckets.map((row) => [row.name, row]));
  const newBuckets = new Map(after.buckets.map((row) => [row.name, row]));
  if (
    previous.size !== before.tables.length ||
    oldBuckets.size !== before.buckets.length ||
    before.tables.some(
      (row) => row.count !== null && row.disposition !== disposition(row.name),
    )
  )
    throw new SnapshotAuditError(
      "Before-wipe report has inconsistent inventory entries",
    );

  const tables = [...new Set([...previous.keys(), ...current.keys()])]
    .sort()
    .map((name) => {
      const from = previous.get(name)?.count ?? null;
      const to = current.get(name)?.count ?? null;
      const kind = disposition(name);
      return {
        name,
        before: from,
        after: to,
        disposition: kind,
        verified:
          from !== null &&
          to !== null &&
          (kind === "clear"
            ? to === "0"
            : kind === "service-metadata" && from === to),
      };
    });
  const buckets = [...new Set([...oldBuckets.keys(), ...newBuckets.keys()])]
    .sort()
    .map((name) => {
      const from = oldBuckets.get(name);
      const to = newBuckets.get(name);
      return {
        name,
        before: from?.count ?? null,
        after: to?.count ?? null,
        verified:
          from?.public === false &&
          to?.public === false &&
          to.count === "0" &&
          legacyBuckets.includes(name),
      };
    });
  const beforeChecks = summarizeWipeCounts(before);
  const afterChecks = summarizeWipeCounts(after);
  const schemaDrift =
    JSON.stringify(before.otherSchemas) !== JSON.stringify(after.otherSchemas);
  return {
    source: after.source,
    beforeCapturedAt: before.capturedAt,
    afterCapturedAt: after.capturedAt,
    tables,
    buckets,
    beforeChecks,
    afterChecks,
    schemaDrift,
    executionAuthorized: false,
    countsVerified:
      !schemaDrift &&
      tables.every((row) => row.verified) &&
      buckets.every((row) => row.verified) &&
      [beforeChecks, afterChecks].every(
        (checks) =>
          !checks.missingTables.length &&
          !checks.storageCountsDisagree &&
          !checks.missingBuckets.length &&
          !checks.unreviewedBuckets.length &&
          !checks.unreviewedTables.length,
      ),
  };
}
