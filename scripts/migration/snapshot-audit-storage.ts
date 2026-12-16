import { createHash } from "node:crypto";
import {
  invoiceFileExtension,
  invoiceFileSignatureMatches,
} from "../../src/shared/invoice-file-types";
import { inspectLegacyOriginals } from "./legacy-snapshot-inventory";
import {
  proofFromDigests,
  sha256,
  SnapshotAuditError,
  type AuditTxn,
  type Proof,
  type connectionIdentity,
} from "./snapshot-audit-core";

export const legacyBuckets = [
  "invoice-files",
  "whatsapp-delivery-private",
] as const;
export const candidateBucket = "invoices";
const exactLength = /^(0|[1-9][0-9]*)$/;
const legacyBucketName = (
  name: string,
): name is (typeof legacyBuckets)[number] =>
  legacyBuckets.some((bucket) => bucket === name);

export type CatalogObject = {
  id: string;
  bucket: string;
  path: string;
  version: string | null;
  mime: string | null;
  size: string | null;
  etag: string | null;
  rowDigest: string;
};
type BucketEntry = {
  name: string;
  public: boolean | null;
  settingsDigest: string;
};
type Catalog = {
  buckets: BucketEntry[];
  objects: CatalogObject[];
};
type Original = {
  object: CatalogObject;
  invoiceId: string;
  workspaceId: string;
  ownerId: string;
  path: string;
  fileName: string;
  mime: string;
  size: string;
};
type StorageSnapshot = {
  catalog: Catalog;
  originals: Original[];
  holds: Record<string, number>;
  metadata: Proof;
  fileIds: Proof | null;
  fixtureBytes?: Map<string, ObjectBytes>;
};
type ObjectBytes = { sha256: string; signatureMatches: boolean };

export async function readStorageCatalog(
  tx: AuditTxn,
): Promise<Catalog | null> {
  const [tables] = await tx<
    { available: boolean }[]
  >`select to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null as available`;
  if (!tables.available) return null;
  const buckets = await tx<BucketEntry[]>`
    select b.id as name,b.public,encode(sha256(convert_to(jsonb_build_array(b.id,b.name,b.public,
      to_jsonb(b)->'file_size_limit',to_jsonb(b)->'allowed_mime_types')::text,'UTF8')),'hex') as "settingsDigest"
    from storage.buckets b order by b.id collate "C"`;
  const rows = tx<CatalogObject[]>`
    select o.id::text as id,o.bucket_id as bucket,o.name as path,to_jsonb(o)->>'version' as version,
      to_jsonb(o)->'metadata'->>'mimetype' as mime,to_jsonb(o)->'metadata'->>'size' as size,
      to_jsonb(o)->'metadata'->>'eTag' as etag,
      encode(sha256(convert_to((to_jsonb(o) - 'last_accessed_at')::text,'UTF8')),'hex') as "rowDigest"
    from storage.objects o order by o.bucket_id collate "C",o.name collate "C",o.id`;
  const objects: CatalogObject[] = [];
  for await (const page of rows.cursor(512)) objects.push(...page);
  return { buckets, objects };
}

function originalRow(original: Original) {
  return [
    original.workspaceId,
    original.invoiceId,
    original.ownerId,
    original.path,
    original.fileName,
    original.mime,
    original.size,
  ];
}
const digestRows = (rows: unknown[]) =>
  proofFromDigests(rows.map((row) => sha256(JSON.stringify(row))));
const originalMetadata = (originals: Original[]) =>
  digestRows(originals.map(originalRow));

export async function legacyStorageSnapshot(
  tx: AuditTxn,
): Promise<StorageSnapshot> {
  const catalog = await readStorageCatalog(tx);
  if (!catalog)
    throw new SnapshotAuditError("Legacy storage catalog is unavailable");
  const [links] = await tx<{ available: boolean }[]>`
    select to_regclass('public.invoice_files') is not null
      and to_regclass('public.invoices') is not null
      and to_regclass('public.workspaces') is not null as available`;
  if (!links.available)
    return {
      catalog,
      originals: [],
      holds: { "legacy-file-link-schema-unavailable": 1 },
      metadata: originalMetadata([]),
      fileIds: null,
    };
  const fileRows = await tx<
    Parameters<typeof inspectLegacyOriginals>[0]["fileRows"]
  >`
    select id::text as id,invoice_id::text as "invoiceId",workspace_id::text as "workspaceId",storage_path as path,
      file_name as name,mime_type as mime,size_bytes::text as size from public.invoice_files`;
  const invoiceOwners = await tx<
    Parameters<typeof inspectLegacyOriginals>[0]["invoiceOwners"]
  >`
    select distinct i.id::text as id,i.workspace_id::text as "workspaceId",w.owner_id::text as "ownerId"
    from public.invoice_files f join public.invoices i on i.id=f.invoice_id
    join public.workspaces w on w.id=i.workspace_id`;
  const byObject = new Map(catalog.objects.map((o) => [o.id, o]));
  const scoped = inspectLegacyOriginals({
    fileRows,
    invoiceOwners,
    objects: catalog.objects.flatMap((o) =>
      legacyBucketName(o.bucket)
        ? [
            {
              ...o,
              bucket: o.bucket,
              sha256: null,
            },
          ]
        : [],
    ),
  });
  const byFile = new Map(fileRows.map((f) => [f.id, f]));
  const byInvoice = new Map(invoiceOwners.map((i) => [i.id, i]));
  const originals: Original[] = [];
  const holds: Record<string, number> = {};
  for (const proof of scoped.files) {
    if (proof.reason) {
      holds[proof.reason] = (holds[proof.reason] ?? 0) + 1;
      continue;
    }
    const row = byFile.get(proof.fileRowId)!;
    const object = byObject.get(proof.objectId!)!;
    originals.push({
      object,
      invoiceId: row.invoiceId,
      workspaceId: row.workspaceId,
      ownerId: byInvoice.get(row.invoiceId)!.ownerId,
      path: proof.destinationPath!,
      fileName: row.name,
      mime: row.mime!,
      size: BigInt(row.size!).toString(),
    });
  }
  const references = new Set(fileRows.map((row) => row.path));
  const unlinked = catalog.objects.filter(
    (o) => o.bucket === "invoice-files" && !references.has(o.path),
  );
  if (unlinked.length) holds["unreferenced-invoice-objects"] = unlinked.length;
  const deliveryCount = catalog.objects.filter(
    (o) => o.bucket === "whatsapp-delivery-private",
  ).length;
  if (deliveryCount) holds["delivery-archive-unverified"] = deliveryCount;
  return {
    catalog,
    originals,
    holds,
    metadata: originalMetadata(originals),
    fileIds: digestRows(
      fileRows.map((row) => [row.id, row.workspaceId, row.invoiceId]),
    ),
  };
}

export async function candidateStorageSnapshot(
  tx: AuditTxn,
): Promise<StorageSnapshot> {
  const catalog = await readStorageCatalog(tx);
  const rows = await tx<
    (Omit<Original, "object"> & { status: string; ownerMatches: boolean })[]
  >`
    select i.id::text as "invoiceId",i.workspace_id::text as "workspaceId",i.owner_id::text as "ownerId",
      i.file_path as path, i.original_file_name as "fileName",i.mime_type as mime,i.file_size::text as size,
      i.status::text, coalesce(w.owner_id=i.owner_id,false) as "ownerMatches"
    from public.invoices i left join public.workspaces w on w.id=i.workspace_id
    where i.status='uploaded' or i.file_path is not null`;
  const [fixture] = await tx<
    { available: boolean }[]
  >`select to_regclass('worker_fixture.invoice_files') is not null as available`;
  const fixtureRows = fixture.available
    ? await tx<
        (CatalogObject & {
          invoiceId: string;
          workspaceId: string;
          ownerId: string;
          fileName: string;
          sha256: string;
          prefix: string;
        })[]
      >`
    select id::text, invoice_id::text as "invoiceId",workspace_id::text as "workspaceId",owner_id::text as "ownerId",
      ${candidateBucket}::text as bucket,path,original_file_name as "fileName",mime_type as mime,size::text,
      null::text as version,null::text as etag,encode(sha256(bytes),'hex') as sha256,
      encode(substring(bytes from 1 for 8),'hex') as prefix,
      encode(sha256(convert_to((to_jsonb(f)-'bytes')::text,'UTF8')),'hex') as "rowDigest"
    from worker_fixture.invoice_files f`
    : [];
  const source = catalog ?? {
    buckets: fixture.available
      ? [
          {
            name: candidateBucket,
            public: false,
            settingsDigest: sha256("worker_fixture.invoice_files/v1"),
          },
        ]
      : [],
    objects: fixtureRows,
  };
  const byPath = new Map(
    source.objects
      .filter((o) => o.bucket === candidateBucket)
      .map((o) => [o.path, o]),
  );
  const holds: Record<string, number> = {};
  const fixturePaths = new Map(fixtureRows.map((row) => [row.path, row]));
  const originals = rows.flatMap((row) => {
    const object = byPath.get(row.path);
    const fixtureRow = fixturePaths.get(row.path);
    if (
      !object ||
      row.status !== "uploaded" ||
      !row.ownerMatches ||
      object.mime !== row.mime ||
      object.size !== row.size ||
      !row.fileName ||
      !invoiceFileExtension(row.mime) ||
      row.path !==
        `${row.ownerId}/${row.invoiceId}${invoiceFileExtension(row.mime)}` ||
      (!catalog &&
        (!fixtureRow ||
          fixtureRow.invoiceId !== row.invoiceId ||
          fixtureRow.workspaceId !== row.workspaceId ||
          fixtureRow.ownerId !== row.ownerId ||
          fixtureRow.fileName !== row.fileName))
    ) {
      holds["invalid-candidate-original"] =
        (holds["invalid-candidate-original"] ?? 0) + 1;
      return [];
    }
    return [{ ...row, object }];
  });
  if (byPath.size !== originals.length)
    holds["unreconciled-candidate-objects"] = byPath.size - originals.length;
  return {
    catalog: source,
    originals,
    holds,
    metadata: originalMetadata(originals),
    fileIds: fixture.available
      ? digestRows(
          fixtureRows.map((row) => [row.id, row.workspaceId, row.invoiceId]),
        )
      : null,
    ...(!catalog && fixture.available
      ? {
          fixtureBytes: new Map(
            fixtureRows.map((o) => [
              o.id,
              {
                sha256: o.sha256,
                signatureMatches: invoiceFileSignatureMatches(
                  o.mime,
                  Buffer.from(o.prefix, "hex"),
                ),
              },
            ]),
          ),
        }
      : {}),
  };
}

export function summarizeBuckets(
  catalog: Catalog,
  bytes: Map<string, ObjectBytes> | null,
) {
  const names = [
    ...new Set([
      ...catalog.buckets.map((b) => b.name),
      ...catalog.objects.map((o) => o.bucket),
    ]),
  ].sort();
  return names.map((name) => {
    const bucket = catalog.buckets.find((b) => b.name === name);
    const objects = catalog.objects.filter((o) => o.bucket === name);
    const complete = bytes !== null && objects.every((o) => bytes.has(o.id));
    return {
      name,
      public: bucket?.public ?? null,
      settingsSha256: bucket?.settingsDigest ?? null,
      catalog: proofFromDigests(objects.map((o) => o.rowDigest)),
      bytes: complete
        ? digestRows(
            objects.map((o) => [o.path, o.size, bytes!.get(o.id)!.sha256]),
          )
        : null,
    };
  });
}

export function storageSummary(
  snapshot: StorageSnapshot,
  hashes: Map<string, ObjectBytes> | null,
  failedReads = 0,
) {
  const bytes = snapshot.fixtureBytes ?? hashes;
  const invalidSignatures = snapshot.originals.filter(
    (row) => bytes?.get(row.object.id)?.signatureMatches === false,
  ).length;
  return {
    buckets: summarizeBuckets(snapshot.catalog, bytes),
    originals: {
      metadata: snapshot.metadata,
      fileIds: snapshot.fileIds,
      bytes:
        snapshot.originals.length === 0
          ? proofFromDigests([])
          : bytes &&
              snapshot.originals.every(
                (row) => bytes.get(row.object.id)?.signatureMatches,
              )
            ? digestRows(
                snapshot.originals.map((row) => [
                  ...originalRow(row),
                  bytes.get(row.object.id)!.sha256,
                ]),
              )
            : null,
    },
    holds: {
      ...snapshot.holds,
      ...(failedReads ? { "object-byte-read-failed": failedReads } : {}),
      ...(invalidSignatures
        ? { "invalid-original-signature": invalidSignatures }
        : {}),
    },
  };
}

type StorageReader = (object: CatalogObject) => Promise<ObjectBytes>;
export function storageReader(
  identity: ReturnType<typeof connectionIdentity>,
  options: { token?: string; apiKey?: string; origin?: string } = {},
  request: typeof fetch = fetch,
): StorageReader | null {
  const { token, apiKey, origin: configuredOrigin } = options;
  if (!token && !configuredOrigin && !apiKey) return null;
  if (!token)
    throw new SnapshotAuditError(
      "Object checksums require an explicit storage read token",
    );
  const configured =
    configuredOrigin ??
    (identity.projectRef ? `https://${identity.projectRef}.supabase.co` : "");
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new SnapshotAuditError(
      "Object reads require an explicit matching storage origin",
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (identity.loopback
      ? url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
      : !identity.projectRef ||
        url.origin !== `https://${identity.projectRef}.supabase.co`)
  )
    throw new SnapshotAuditError(
      "Storage origin must match the snapshot database project",
    );
  return async (object) => {
    const segments = object.path.split("/");
    if (
      [object.bucket, ...segments].some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          /[\\\u0000-\u001f\u007f]/u.test(segment),
      ) ||
      !object.size ||
      !exactLength.test(object.size)
    )
      throw new SnapshotAuditError(
        "Unsupported storage object for byte verification",
      );
    const name = [object.bucket, ...segments].map(encodeURIComponent).join("/");
    const response = await request(
      new URL(`/storage/v1/object/authenticated/${name}`, url),
      {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: apiKey ?? token,
          "Accept-Encoding": "identity",
        },
        signal: AbortSignal.timeout(45_000),
      },
    );
    const etag = (value: string) => value.replace(/^"|"$/g, "");
    const responseEtag = response.headers.get("etag");
    const contentEncoding = response.headers.get("content-encoding");
    if (
      !response.ok ||
      !response.body ||
      response.redirected ||
      (contentEncoding && contentEncoding !== "identity") ||
      (object.etag &&
        (!responseEtag || etag(responseEtag) !== etag(object.etag))) ||
      (object.mime &&
        response.headers.get("content-type")?.split(";")[0] !== object.mime)
    ) {
      await response.body?.cancel();
      throw new SnapshotAuditError(
        "Storage object response could not be verified",
      );
    }
    const reader = response.body.getReader();
    const digest = createHash("sha256");
    const expected = BigInt(object.size);
    let size = 0n;
    const prefix: number[] = [];
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += BigInt(chunk.value.byteLength);
        if (size > expected)
          throw new SnapshotAuditError(
            "Storage object size differs from catalog",
          );
        if (prefix.length < 8)
          prefix.push(...chunk.value.slice(0, 8 - prefix.length));
        digest.update(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (size !== expected)
      throw new SnapshotAuditError(
        "Storage object byte length differs from catalog",
      );
    return {
      sha256: digest.digest("hex"),
      signatureMatches: invoiceFileSignatureMatches(
        object.mime,
        new Uint8Array(prefix),
      ),
    };
  };
}

export async function hashBucketObjects(
  catalog: Catalog,
  reader: StorageReader,
) {
  const digests = new Map<string, ObjectBytes>();
  let failures = 0;
  for (const object of catalog.objects) {
    const bucket = catalog.buckets.find((b) => b.name === object.bucket);
    if (bucket?.public !== false) {
      failures++;
      continue;
    }
    try {
      digests.set(object.id, await reader(object));
    } catch {
      failures++;
    }
  }
  return { digests, failures };
}
