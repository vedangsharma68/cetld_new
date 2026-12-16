import { createHash } from "node:crypto";
import postgres, {
  type PendingQuery,
  type Row,
  type TransactionSql,
} from "postgres";
import { z } from "zod";

export const countString = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const sha256String = z.string().regex(/^[a-f0-9]{64}$/);
export const proofSchema = z.strictObject({
  count: countString,
  sha256: sha256String,
});
export type Proof = z.infer<typeof proofSchema>;
export type AuditTxn = TransactionSql;
export type TableName = { schema: string; table: string };
export const proofAlgorithm = "sha256-sorted-row-sha256-lf/v1";
const knownLegacyProject = "mbprssoufdelbszsawwu";
const projectPattern = /^[a-z0-9]{20}$/;

export class SnapshotAuditError extends Error {}

export function connectionIdentity(dsn: string, candidateProject?: string) {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    throw new SnapshotAuditError("Invalid explicit snapshot database URL");
  }
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.username ||
    !url.pathname.slice(1) ||
    url.search ||
    url.hash
  )
    throw new SnapshotAuditError(
      "Use an explicit PostgreSQL URL without connection overrides",
    );
  const loopback = url.hostname === "127.0.0.1";
  const direct = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname)?.[1];
  const pooler = /^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(url.hostname)
    ? /\.([a-z0-9]{20})$/.exec(decodeURIComponent(url.username))?.[1]
    : undefined;
  const projectRef = direct ?? pooler ?? null;
  if (candidateProject !== undefined) {
    const loopbackFixture =
      loopback &&
      candidateProject === "loopback" &&
      ["/cetld_workers_test", "/cetld_snapshot_audit_test"].includes(
        url.pathname,
      );
    const hostedFixture =
      !loopback &&
      projectPattern.test(candidateProject) &&
      projectRef === candidateProject &&
      projectRef !== knownLegacyProject;
    if (!loopbackFixture && !hostedFixture)
      throw new SnapshotAuditError(
        "Candidate database does not match the explicit throwaway project",
      );
  }
  return {
    url,
    loopback,
    projectRef,
    fingerprint: createHash("sha256")
      .update(
        projectRef
          ? `supabase:${projectRef}`
          : `${url.hostname}:${url.port || "5432"}${url.pathname}`,
      )
      .digest("hex"),
  };
}

export async function withReadOnlySnapshot<T>(
  identity: ReturnType<typeof connectionIdentity>,
  read: (tx: AuditTxn) => Promise<T>,
): Promise<T> {
  const client = postgres(identity.url.toString(), {
    max: 1,
    prepare: false,
    connect_timeout: 6,
    ssl: identity.loopback ? false : { rejectUnauthorized: true },
    onnotice: () => {},
    connection: { application_name: "cetld_snapshot_audit" },
  });
  try {
    return (await client.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        await tx`set local search_path = pg_catalog`;
        await tx`set local time zone 'UTC'`;
        await tx`set local datestyle = 'ISO, YMD'`;
        await tx`set local intervalstyle = 'iso_8601'`;
        await tx`set local bytea_output = 'hex'`;
        await tx`set local extra_float_digits = 3`;
        await tx`set local row_security = off`;
        await tx`set local statement_timeout = '180s'`;
        await tx`set local lock_timeout = '2s'`;
        await tx`set local idle_in_transaction_session_timeout = '30s'`;
        const [settings] = await tx<
          { readonly: string; isolation: string; encoding: string }[]
        >`
        select current_setting('transaction_read_only') as readonly,
          current_setting('transaction_isolation') as isolation, current_setting('server_encoding') as encoding`;
        if (
          settings?.readonly !== "on" ||
          settings.isolation !== "repeatable read" ||
          settings.encoding !== "UTF8"
        )
          throw new SnapshotAuditError(
            "Expected a read-only repeatable-read UTF-8 snapshot",
          );
        return read(tx);
      },
    )) as T;
  } finally {
    await client.end({ timeout: 3 });
  }
}

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function proofFromDigests(digests: string[]): Proof {
  const hash = createHash("sha256");
  for (const digest of digests.sort()) hash.update(digest + "\n");
  return { count: String(digests.length), sha256: hash.digest("hex") };
}

export async function queryProof(
  tx: AuditTxn,
  query: PendingQuery<Row[]>,
): Promise<Proof> {
  const cursor = tx<{ digest: string }[]>`
    select proof.digest from (
      select encode(sha256(convert_to(to_jsonb(source_row)::text,'UTF8')),'hex') as digest
      from (${query}) source_row
    ) proof order by proof.digest collate "C"`;
  const hash = createHash("sha256");
  let count = 0n;
  for await (const page of cursor.cursor(512)) {
    for (const { digest } of page) {
      hash.update(digest + "\n");
      count++;
    }
  }
  return { count: count.toString(), sha256: hash.digest("hex") };
}

export function readTableNames(tx: AuditTxn, side: "legacy" | "candidate") {
  return tx<TableName[]>`
    select n.nspname::text as schema, c.relname::text as table
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind in ('r','p') and not c.relispartition
      and ((
        ${side}='legacy' and (n.nspname in ('app','public') or (n.nspname='auth' and c.relname in ('users','identities')))
      ) or (
        ${side}='candidate' and n.nspname in ('public','worker_fixture')
      ))
    order by n.nspname collate "C", c.relname collate "C"`;
}

export async function readTableProofs(tx: AuditTxn, tables: TableName[]) {
  const proofs: ({
    schema: string;
    table: string;
    columnsSha256: string;
  } & Proof)[] = [];
  for (const { schema, table } of tables) {
    try {
      const columns = await tx`
        select a.attnum::text as position, a.attname::text as name,
          format_type(a.atttypid,a.atttypmod) as type, a.attnotnull as required,
          pg_get_expr(d.adbin,d.adrelid) as default_value, a.attidentity as identity,
          a.attgenerated as generated
        from pg_attribute a join pg_class c on c.oid=a.attrelid
        join pg_namespace n on n.oid=c.relnamespace
        left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
        where n.nspname=${schema} and c.relname=${table} and a.attnum>0 and not a.attisdropped
        order by a.attnum`;
      const rows = await queryProof(
        tx,
        tx`select * from ${tx(schema)}.${tx(table)}`,
      );
      proofs.push({
        schema,
        table,
        columnsSha256: sha256(JSON.stringify(columns)),
        ...rows,
      });
    } catch (error) {
      throw relationError(`Cannot fully read ${schema}.${table}`, error);
    }
  }
  return proofs;
}

export function relationError(label: string, error: unknown) {
  const safe = /^[\w. -]+$/.test(label)
    ? label
    : "Snapshot relation read failed";
  const code = error instanceof postgres.PostgresError ? error.code : null;
  return new SnapshotAuditError(
    code && /^[0-9A-Z]{5}$/.test(code) ? `${safe} (${code})` : safe,
  );
}

export function reportAuditFailure(error: unknown) {
  // Connection options, SQL parameters and API response bodies may contain
  // credentials and private values. Only render authored messages or SQLSTATE.
  const shown =
    error instanceof SnapshotAuditError
      ? error.message
      : relationError("Snapshot read failed", error).message;
  process.stderr.write(shown + "\n");
  process.exitCode = 1;
}
