import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { expectedLegacyTables } from "../../scripts/migration/expected-legacy-tables";
import { rehearseSyntheticTransfer } from "../../scripts/migration/rehearse-synthetic-transfer";
import {
  collectLegacyAudit,
  reconcileCandidateAudit,
} from "../../scripts/migration/snapshot-audit";
import {
  connectionIdentity,
  sha256,
  withReadOnlySnapshot,
} from "../../scripts/migration/snapshot-audit-core";
import { storageReader } from "../../scripts/migration/snapshot-audit-storage";
import { createNativePostgresFixture } from "../fixtures/native-postgres.mjs";
import { coreFixture } from "./core-fixture";
import { financialFixture } from "./financial-fixture";

const execute = promisify(execFile);
const dummyBytes = "%PDF-1.7\nfixture A\n%%EOF\n";
const legacyPath = "synthetic/original.pdf";
const testToken = "local-storage-read-token";
const utc = "2026-11-24T00:00:00Z";
let native: Awaited<ReturnType<typeof createNativePostgresFixture>> | undefined;
let legacy: Sql;
let candidate: Sql;
let legacyDsn: string, candidateDsn: string;

async function freePort() {
  const server = createServer();
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string")
    throw Error("Fixture port unavailable");
  return address.port;
}

async function loadLegacyShape() {
  await legacy`create schema app`;
  await legacy`create schema auth`;
  await legacy`create schema storage`;
  await legacy`create table auth.users (id uuid,email text,encrypted_password text,email_confirmed_at timestamptz,
    banned_until timestamptz,deleted_at timestamptz,is_sso_user boolean,is_anonymous boolean,raw_user_meta_data jsonb,
    email_change text,phone text,phone_change text)`;
  await legacy`create table auth.identities (provider text, provider_id text, user_id uuid, identity_data jsonb)`;
  await legacy`create table public.invoice_files (id uuid, workspace_id uuid, invoice_id uuid, storage_path text,
    file_name text, mime_type text, size_bytes bigint, created_at timestamptz, updated_at timestamptz)`;
  await legacy`create table storage.buckets (id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[])`;
  await legacy`create table storage.objects (id uuid primary key,bucket_id text,name text,version text,metadata jsonb,last_accessed_at timestamptz)`;
  for (const qualified of expectedLegacyTables) {
    if (
      ["auth.users", "auth.identities", "public.invoice_files"].includes(
        qualified,
      )
    )
      continue;
    const [schema, table] = qualified.split(".");
    const columns =
      schema === "public"
        ? await candidate<{ name: string; type: string }[]>`
      select a.attname::text as name,format_type(a.atttypid,a.atttypmod) as type
      from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid
      where n.nspname='public' and c.relname=${table} and a.attnum>0 and not a.attisdropped order by a.attnum`
        : [];
    // Native fixture duplicates compatible column types while keeping legacy
    // names and rows independent of the candidate importer.
    const definition = columns.length
      ? columns
          .map((c) => `"${c.name.replaceAll('"', '""')}" ${c.type}`)
          .join(",")
      : "fixture_data jsonb";
    await legacy`create table ${legacy(schema)}.${legacy(table)} (${legacy.unsafe(definition)})`;
  }
  await legacy`alter table public.invoices drop column status`;
  await legacy`alter table public.invoices rename column financial_status to status`;
  await legacy`alter table public.invoices rename column amount to total_amount`;
}

async function syntheticImport() {
  const core = coreFixture(),
    financial = financialFixture();
  const [owner] = core.users;
  const [workspace] = core.workspaces;
  const [invoice] = financial.invoices;
  invoice.total_amount = "9007199254740993.01";
  const file = {
    id: randomUUID(),
    workspace_id: workspace.id,
    invoice_id: invoice.id,
    storage_path: legacyPath,
    file_name: "fixture original.pdf",
    mime_type: "application/pdf",
    size_bytes: String(Buffer.byteLength(dummyBytes)),
    created_at: utc,
    updated_at: utc,
  };
  const identities = [
    {
      provider: "google",
      provider_id: "fixture-google-id",
      user_id: owner.id,
      identity_data: {
        sub: "fixture-google-id",
        email: owner.email,
        email_verified: true,
      },
    },
  ];
  const snapshot = { ...core, ...financial, identities, invoice_files: [file] };
  for (const [schema, table, rows] of [
    ["auth", "users", snapshot.users],
    ["auth", "identities", identities],
    ["public", "workspaces", core.workspaces],
    ["public", "workspace_members", core.members],
    ["public", "customers", core.customers],
    ["public", "invoices", financial.invoices],
    ["public", "payments", financial.payments],
    ["public", "invoice_files", [file]],
  ] as const) {
    await legacy`insert into ${legacy(schema)}.${legacy(table)} select * from jsonb_populate_recordset(null::${legacy(schema)}.${legacy(table)},${JSON.stringify(rows)}::text::jsonb)`;
  }
  await legacy`insert into storage.buckets(id,name,public) values ('invoice-files','invoice-files',false),('whatsapp-delivery-private','whatsapp-delivery-private',false)`;
  await legacy`insert into storage.objects(id,bucket_id,name,version,metadata) values(${randomUUID()},'invoice-files',${legacyPath},'fixture-v1',
    ${legacy.json({ size: Buffer.byteLength(dummyBytes), mimetype: "application/pdf", eTag: '"fixture-etag"' })})`;
  await rehearseSyntheticTransfer(
    { APP_ENV: "test", NEWAPP_WORKER_DATABASE_URL: candidateDsn },
    {
      format: "synthetic-snapshot-transfer/v1",
      core: snapshot,
      whatsapp: [
        {
          format: "synthetic-whatsapp-fixture/v1",
          workspace_id: workspace.id,
          configured_owner_phone: null,
          bindings: [],
          global_suppressions: [],
          queue: [],
        },
      ],
    },
    new Map([
      [
        legacyPath,
        { bytes: Buffer.from(dummyBytes), sha256: sha256(dummyBytes) },
      ],
    ]),
  );
}

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const entry = require.resolve(
    `@embedded-postgres/${process.platform}-${process.arch}`,
  );
  execFileSync(process.execPath, [
    resolve(entry, "../../scripts/hydrate-symlinks.js"),
  ]);
  const port = await freePort();
  native = await createNativePostgresFixture({ port });
  await native.initialise();
  await native.start();
  const base = `postgresql://postgres:local-fixture-only@127.0.0.1:${port}`;
  const admin = postgres(base + "/postgres");
  try {
    await admin`create database cetld_legacy_audit_fixture`;
    await admin`create database cetld_workers_test`;
  } finally {
    await admin.end();
  }
  legacyDsn = base + "/cetld_legacy_audit_fixture";
  candidateDsn = base + "/cetld_workers_test";
  legacy = postgres(legacyDsn, { onnotice: () => {} });
  candidate = postgres(candidateDsn, { onnotice: () => {} });
  await migrate(drizzle(candidate), {
    migrationsFolder: "src/server/db/migrations",
  });
  await migrate(drizzle(candidate), {
    migrationsFolder: "src/server/modules/workers/migrations",
    migrationsSchema: "worker_fixture_history",
  });
  await loadLegacyShape();
  await syntheticImport();
}, 45_000);

afterAll(async () => {
  try {
    await Promise.all([legacy?.end(), candidate?.end()]);
  } finally {
    await native?.stop();
  }
});

function bytesOptions(payload = dummyBytes) {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(String(input)).toBe(
      "http://127.0.0.1:7777/storage/v1/object/authenticated/invoice-files/synthetic/original.pdf",
    );
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${testToken}`,
        apikey: "local-read-api-key",
      },
    });
    return new Response(payload, {
      headers: { "content-type": "application/pdf", etag: '"fixture-etag"' },
    });
  };
  return {
    storage: {
      token: testToken,
      apiKey: "local-read-api-key",
      origin: "http://127.0.0.1:7777",
    },
    fetch,
  };
}

it("runs the read-only inventory CLI and reconciles imported IDs, exact balances and private byte hashes", async () => {
  await expect(
    withReadOnlySnapshot(
      connectionIdentity(legacyDsn),
      (tx) => tx`update public.invoices set total_amount=0`,
    ),
  ).rejects.toMatchObject({ code: "25006" });
  const { stdout } = await execute(
    process.execPath,
    ["--import", "tsx", "scripts/migration/read-legacy-snapshot.ts"],
    {
      env: { ...process.env, CETLD_LEGACY_INVENTORY_DSN: legacyDsn },
    },
  );
  expect(stdout).not.toContain("synthetic@example.invalid");
  expect(stdout).not.toContain(dummyBytes);
  expect(stdout).not.toContain(legacyPath);
  const catalog = JSON.parse(stdout);
  expect(catalog.tables).toHaveLength(74);
  expect(catalog.storage.buckets).toMatchObject([
    {
      name: "invoice-files",
      public: false,
      catalog: { count: "1" },
      bytes: null,
    },
    {
      name: "whatsapp-delivery-private",
      public: false,
      catalog: { count: "0" },
      bytes: null,
    },
  ]);
  const incomplete = await reconcileCandidateAudit(
    catalog,
    candidateDsn,
    "loopback",
  );
  expect(incomplete.comparisons).toContainEqual(
    expect.objectContaining({
      scope: "original-file-bytes",
      status: "unverified",
    }),
  );
  const verified = await collectLegacyAudit(legacyDsn, bytesOptions());
  expect(verified.storage.buckets[0].bytes?.count).toBe("1");
  const result = await reconcileCandidateAudit(
    verified,
    candidateDsn,
    "loopback",
  );
  expect(
    result.status,
    result.comparisons.map((c) => `${c.scope}:${c.status}`).join(" "),
  ).toBe("matched");
  expect(result.realImportAllowed).toBe(false);
  expect(result.candidateTables).toContainEqual(
    expect.objectContaining({
      schema: "public",
      table: "invoices",
      count: "1",
    }),
  );
  const dir = await mkdtemp(join(tmpdir(), "cetld-audit-fixture-"));
  try {
    const path = join(dir, "source.json");
    await writeFile(path, JSON.stringify(verified), { mode: 0o600 });
    const { stdout: reconciled } = await execute(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/migration/reconcile-candidate-snapshot.ts",
        path,
      ],
      {
        env: {
          ...process.env,
          CETLD_CANDIDATE_AUDIT_DSN: candidateDsn,
          CETLD_CANDIDATE_AUDIT_PROJECT: "loopback",
        },
      },
    );
    expect(JSON.parse(reconciled).status).toBe("matched");
    await candidate`update public.invoices set amount=9007199254740993.02`;
    try {
      const changed = await reconcileCandidateAudit(
        verified,
        candidateDsn,
        "loopback",
      );
      expect(changed.comparisons).toContainEqual(
        expect.objectContaining({ scope: "invoices", status: "mismatch" }),
      );
      await expect(
        execute(
          process.execPath,
          [
            "--import",
            "tsx",
            "scripts/migration/reconcile-candidate-snapshot.ts",
            path,
          ],
          {
            env: {
              ...process.env,
              CETLD_CANDIDATE_AUDIT_DSN: candidateDsn,
              CETLD_CANDIDATE_AUDIT_PROJECT: "loopback",
            },
          },
        ),
      ).rejects.toMatchObject({ code: 2 });
    } finally {
      await candidate`update public.invoices set amount=9007199254740993.01`;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const different = await collectLegacyAudit(
    legacyDsn,
    bytesOptions(dummyBytes.replace("fixture A", "fixture B")),
  );
  expect(
    (await reconcileCandidateAudit(different, candidateDsn, "loopback"))
      .comparisons,
  ).toContainEqual(
    expect.objectContaining({
      scope: "original-file-bytes",
      status: "mismatch",
    }),
  );
}, 30_000);

it("surfaces schema and held-table drift, and leaves a failed object read unverified", async () => {
  await legacy`create table app.unreviewed_fixture (id bigint)`;
  await legacy`insert into app.unreviewed_fixture values (9007199254740993)`;
  await legacy`insert into app.accounting_connection_epochs values ('{"synthetic":"held"}'::jsonb)`;
  try {
    const report = await collectLegacyAudit(legacyDsn, {
      ...bytesOptions(),
      fetch: async () => new Response("fixture denied", { status: 403 }),
    });
    expect(report.drift.unexpected).toEqual(["app.unreviewed_fixture"]);
    expect(report.storage.holds).toMatchObject({
      "object-byte-read-failed": 1,
    });
    const result = await reconcileCandidateAudit(
      report,
      candidateDsn,
      "loopback",
    );
    expect(result.status).toBe("attention-required");
    expect(result.heldTables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "app.unreviewed_fixture",
          disposition: "unexpected-table",
          count: "1",
        }),
        expect.objectContaining({
          table: "app.accounting_connection_epochs",
          disposition: "protected-state-blocker",
          count: "1",
        }),
      ]),
    );
  } finally {
    await legacy`drop table app.unreviewed_fixture`;
    await legacy`delete from app.accounting_connection_epochs`;
  }
}, 20_000);

it("pins the throwaway project and storage origin and refuses path escapes before requesting bytes", async () => {
  const dsn =
    "postgresql://reader:fixture@db.abcdefghijklmnopqrst.supabase.co:5432/postgres";
  expect(() => connectionIdentity(dsn, "bcdefghijklmnopqrstu")).toThrow(
    /throwaway/,
  );
  expect(() =>
    connectionIdentity(
      "postgresql://reader:fixture@db.mbprssoufdelbszsawwu.supabase.co:5432/postgres",
      "mbprssoufdelbszsawwu",
    ),
  ).toThrow(/throwaway/);
  expect(() =>
    storageReader(connectionIdentity(dsn), {
      token: testToken,
      origin: "https://different.supabase.co",
    }),
  ).toThrow(/must match/);
  let calls = 0;
  const reader = storageReader(
    connectionIdentity(legacyDsn),
    bytesOptions().storage,
    async () => {
      calls++;
      return new Response();
    },
  )!;
  await expect(
    reader({
      id: randomUUID(),
      bucket: "invoice-files",
      path: "../private",
      mime: "application/pdf",
      size: "1",
      etag: null,
      version: null,
      rowDigest: "a".repeat(64),
    }),
  ).rejects.toThrow(/Unsupported storage object/);
  expect(calls).toBe(0);
});
