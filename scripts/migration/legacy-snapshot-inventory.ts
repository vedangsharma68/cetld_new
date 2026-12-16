import { z } from "zod";
import { invoiceFileExtension } from "../../src/shared/invoice-file-types";
import { expectedLegacyTables } from "./expected-legacy-tables";
import { inspectLegacyTableCoverage } from "./inspect-legacy-table-coverage";

type Table = (typeof expectedLegacyTables)[number];
const core: readonly Table[] = [
  "auth.identities",
  "auth.users",
  "public.business_records",
  "public.customers",
  "public.invoice_correction_audits",
  "public.invoice_files",
  "public.invoice_number_sequences",
  "public.invoice_reopening_proposals",
  "public.invoices",
  "public.payment_reversals",
  "public.payments",
  "public.profiles",
  "public.workspace_ai_settings",
  "public.workspace_members",
  "public.workspace_settings",
  "public.workspaces",
];
const scopedHistory: readonly Table[] = [
  "public.whatsapp_consents",
  "public.whatsapp_global_suppressions",
  "public.whatsapp_inbound_events",
  "public.whatsapp_messages",
  "public.whatsapp_owner_verifications",
  "public.whatsapp_suppressions",
];
const historyArchive: readonly Table[] = [
  "app.accounting_refresh_permits",
  "app.invoice_lifecycle_write_context",
  "app.invoice_total_correction_context",
  "app.signup_invites",
  "app.test_invoice_creations",
  "app.zoho_capture_write_context",
  "public.ai_provider_health",
  "public.cetld_accounting_oauth_states",
  "public.owner_assistant_token_receipts",
  "public.owner_assistant_turns",
  "public.whatsapp_conversation_turns",
  "public.whatsapp_inbound_media",
  "public.whatsapp_owner_contact_recovery",
  "public.whatsapp_provider_memory",
];
const rebuildWithProof: readonly Table[] = [
  "app.private_dispatch_alias_cache",
  "app.private_dispatch_customer_parties",
  "app.private_dispatch_global_keys",
  "app.private_dispatch_index_state",
  "app.private_dispatch_raw_edges",
  "app.private_dispatch_sources",
  "app.private_dispatch_witnesses",
  "app.private_invoice_canonical_inputs",
  "app.private_invoice_capture_epochs",
  "app.private_invoice_capture_state",
  "public.whatsapp_private_invoice_backfill",
  "public.whatsapp_private_invoice_terms",
];
const protectedState: readonly Table[] = [
  "app.accounting_connection_epochs",
  "app.accounting_invoice_admissions",
  "app.first_party_reminder_button_events",
  "app.first_party_reminder_dispatches",
  "app.first_party_reminder_receipt_events",
  "app.first_party_reminder_templates",
  "app.offline_invoice_businesses",
  "app.reminder_approvals",
  "app.reminder_delivery_evaluations",
  "app.whatsapp_service_deliveries",
  "app.zoho_capture_completion",
  "app.zoho_customer_origins",
  "app.zoho_export_operations",
  "app.zoho_invoice_origins",
  "public.cetld_accounting_connections",
  "public.cetld_accounting_sync_records",
  "public.cetld_core_automation_delivery_claims",
  "public.cetld_core_automation_events",
  "public.cetld_core_automation_messages",
  "public.invoice_lifecycle_proposals",
  "public.owner_assistant_proposals",
  "public.whatsapp_direct_write_receipts",
  "public.whatsapp_invoice_update_claims",
  "public.whatsapp_owner_action_receipts",
  "public.whatsapp_pending_actions",
  "public.whatsapp_workspace_data_proposals",
];
const groups = {
  "mapped-core": core,
  "mapped-scoped-evidence": scopedHistory,
  "sealed-history-candidate": historyArchive,
  "rebuild-and-compare": rebuildWithProof,
  "protected-state-blocker": protectedState,
} as const;
export type LegacyDisposition = keyof typeof groups;
export const legacySnapshotTablePlan = Object.fromEntries(
  Object.entries(groups).flatMap(([disposition, tables]) =>
    tables.map((table) => [table, disposition]),
  ),
) as Record<Table, LegacyDisposition>;

const bucketName = z.enum(["invoice-files", "whatsapp-delivery-private"]);
const count = z.string().regex(/^(0|[1-9][0-9]*)$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const uuid = z.uuid();
const inventories = z.strictObject({
  format: z.literal("cetld-legacy-snapshot-inventory/v1"),
  schemaDigest: sha,
  tables: z.array(z.unknown()),
  buckets: z
    .array(
      z.strictObject({ name: bucketName, count, public: z.literal(false) }),
    )
    .length(2),
  objects: z.array(
    z.strictObject({
      id: uuid,
      bucket: bucketName,
      path: z.string().min(1),
      version: z.string().min(1).nullable(),
      mime: z.string().nullable(),
      size: count,
      sha256: sha,
    }),
  ),
  fileRows: z.array(
    z.strictObject({
      id: uuid,
      invoiceId: uuid,
      workspaceId: uuid,
      path: z.string().min(1),
      name: z.string(),
      mime: z.string().nullable(),
      size: count.nullable(),
    }),
  ),
  invoiceOwners: z.array(
    z.strictObject({ id: uuid, workspaceId: uuid, ownerId: uuid }),
  ),
});
function index<K, V>(items: readonly V[], key: (value: V) => K, label: string) {
  const map = new Map<K, V>();
  for (const value of items) {
    const id = key(value);
    if (map.has(id)) throw Error(`Duplicate ${label}`);
    map.set(id, value);
  }
  return map;
}
const unsafeObjectKey = (path: string) =>
  /[\\\u0000-\u001f\u007f:%?#]/u.test(path) ||
  path.split("/").some((segment) => ["", ".", ".."].includes(segment));
const unsafeFileName = (name: string) =>
  !name.trim() || name.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(name);

// Pure review over a frozen manifest. This has no service clients or path IO.
export function reviewLegacySnapshotInventory(input: unknown) {
  const source = inventories.parse(input);
  const covered = inspectLegacyTableCoverage(source.tables);
  const tables = covered.map((row) => ({
    ...row,
    disposition: legacySnapshotTablePlan[row.table as Table],
  }));
  if (tables.some((row) => !row.disposition))
    throw Error("Table disposition missing");
  const buckets = index(source.buckets, (row) => row.name, "bucket");
  for (const [bucket, data] of buckets)
    if (
      BigInt(data.count) !==
      BigInt(source.objects.filter((row) => row.bucket === bucket).length)
    )
      throw Error("Bucket object count mismatch");
  const sourceFileCount = tables.find(
    (row) => row.table === "public.invoice_files",
  )!.rowCount;
  if (sourceFileCount !== BigInt(source.fileRows.length))
    throw Error("Invoice file row count mismatch");
  const { files, sealedObjects } = inspectLegacyOriginals(source);
  return {
    schemaDigest: source.schemaDigest,
    tables,
    files,
    sealedObjects,
    realImportAllowed: false as const,
  };
}

type LegacyOriginalInput = Pick<
  z.infer<typeof inventories>,
  "fileRows" | "invoiceOwners"
> & {
  objects: (Omit<
    z.infer<typeof inventories>["objects"][number],
    "sha256" | "size"
  > & {
    sha256: string | null;
    size: string | null;
  })[];
};

export function inspectLegacyOriginals(source: LegacyOriginalInput) {
  const objects = index(
    source.objects,
    (row) => `${row.bucket}/${row.path}`,
    "bucket key",
  );
  index(source.objects, (row) => row.id, "object ID");
  const invoices = index(source.invoiceOwners, (row) => row.id, "invoice ID");
  index(source.fileRows, (row) => row.id, "file row ID");
  const references = new Map<string, number>();
  const originals = new Map<string, number>();
  for (const file of source.fileRows) {
    references.set(file.path, (references.get(file.path) ?? 0) + 1);
    originals.set(file.invoiceId, (originals.get(file.invoiceId) ?? 0) + 1);
  }
  const files = source.fileRows.map((file) => {
    const object = objects.get(`invoice-files/${file.path}`);
    const invoice = invoices.get(file.invoiceId);
    const extension = invoiceFileExtension(file.mime);
    let hold: string | null = null;
    if (!object) hold = "missing-storage-object";
    else if (!invoice || invoice.workspaceId !== file.workspaceId)
      hold = "orphan-or-cross-workspace-file-row";
    else if (unsafeObjectKey(file.path) || unsafeFileName(file.name))
      hold = "unsupported-key-or-name";
    else if (
      (references.get(file.path) ?? 0) > 1 ||
      (originals.get(file.invoiceId) ?? 0) > 1
    )
      hold = "shared-object-or-multiple-originals";
    else if (
      !extension ||
      !file.size ||
      BigInt(file.size) < 1n ||
      BigInt(file.size) > 10485760n
    )
      hold = "unsupported-original-format-or-size";
    else if (
      file.mime !== object.mime ||
      object.size === null ||
      !/^(0|[1-9][0-9]*)$/.test(object.size) ||
      BigInt(file.size) !== BigInt(object.size)
    )
      hold = "declared-metadata-mismatch";
    return {
      fileRowId: file.id,
      invoiceId: file.invoiceId,
      workspaceId: file.workspaceId,
      objectId: object?.id ?? null,
      disposition: hold ? "hold" : "candidate-copy",
      reason: hold,
      sourceSha256: object?.sha256 ?? null,
      sourceSize: object?.size ?? null,
      destinationPath:
        !hold && invoice
          ? `${invoice.ownerId}/${file.invoiceId}${extension}`
          : null,
    } as const;
  });
  const heldIds = new Set(
    files
      .filter((file) => file.disposition === "hold")
      .map((file) => file.objectId),
  );
  const sealedObjects = source.objects
    .filter(
      (object) =>
        object.bucket !== "invoice-files" ||
        !references.has(object.path) ||
        heldIds.has(object.id),
    )
    .map((object) => ({
      id: object.id,
      bucket: object.bucket,
      version: object.version,
      sha256: object.sha256,
      size: object.size,
      reason:
        object.bucket === "whatsapp-delivery-private"
          ? "retained-delivery-evidence"
          : references.has(object.path)
            ? "held-invoice-original"
            : "unreferenced-original",
    }));
  return { files, sealedObjects };
}

const copyReceipt = z.strictObject({
  objectId: uuid,
  destination: z.enum(["candidate-private", "sealed-private"]),
  bytesReadBack: count,
  sha256ReadBack: sha,
});

export function reconcileLegacyObjectReceipts(
  inventory: ReturnType<typeof reviewLegacySnapshotInventory>,
  receipts: unknown,
) {
  const actual = index(
    z.array(copyReceipt).parse(receipts),
    (receipt) => receipt.objectId,
    "copy receipt",
  );
  const expected = [
    ...inventory.files
      .filter((file) => file.disposition === "candidate-copy")
      .map((file) => ({
        id: file.objectId!,
        destination: "candidate-private",
        size: file.sourceSize!,
        sha256: file.sourceSha256!,
      })),
    ...inventory.sealedObjects.map((file) => ({
      ...file,
      destination: "sealed-private",
    })),
  ];
  if (actual.size !== expected.length)
    throw Error("Object receipt count mismatch");
  for (const file of expected) {
    const receipt = actual.get(file.id);
    if (
      !receipt ||
      receipt.destination !== file.destination ||
      receipt.bytesReadBack !== file.size ||
      receipt.sha256ReadBack !== file.sha256
    )
      throw Error("Object receipt provenance, byte length or hash mismatch");
  }
  return {
    reconciledObjects: expected.length,
    heldFileRows: inventory.files
      .filter((file) => file.disposition === "hold")
      .map((file) => file.fileRowId),
    realImportAllowed: false as const,
  };
}
