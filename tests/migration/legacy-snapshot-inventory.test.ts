import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { expectedLegacyTables } from "../../scripts/migration/expected-legacy-tables";
import {
  legacySnapshotTablePlan,
  reconcileLegacyObjectReceipts,
  reviewLegacySnapshotInventory,
} from "../../scripts/migration/legacy-snapshot-inventory";

function snapshot() {
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const invoiceId = randomUUID();
  const tables = expectedLegacyTables.map((key) => {
    const [schema, table] = key.split(".");
    return {
      schema,
      table,
      count:
        key === "public.invoice_files"
          ? "1"
          : key === "public.whatsapp_messages"
            ? "9007199254740993"
            : "0",
    };
  });
  const object = (
    bucket: string,
    path: string,
    mime: string,
    hash: string,
  ) => ({
    id: randomUUID(),
    bucket,
    path,
    mime,
    version: "fixture-v1",
    size: "128",
    sha256: hash.repeat(64),
  });
  const original = object(
    "invoice-files",
    "source/original.png",
    "image/png",
    "a",
  );
  const delivery = object(
    "whatsapp-delivery-private",
    "delivery/template.bin",
    "application/octet-stream",
    "b",
  );
  return {
    format: "cetld-legacy-snapshot-inventory/v1",
    schemaDigest: "f".repeat(64),
    tables,
    buckets: [
      { name: "invoice-files", public: false, count: "1" },
      { name: "whatsapp-delivery-private", public: false, count: "1" },
    ],
    objects: [original, delivery],
    invoiceOwners: [{ id: invoiceId, workspaceId, ownerId }],
    fileRows: [
      {
        id: randomUUID(),
        invoiceId,
        workspaceId,
        path: original.path,
        name: "original.png",
        mime: original.mime,
        size: original.size,
      },
    ],
  };
}

describe("complete frozen legacy inventory", () => {
  it("covers every reviewed table and cross-checks the two independent storage inventories", () => {
    expect(Object.keys(legacySnapshotTablePlan).sort()).toEqual(
      [...expectedLegacyTables].sort(),
    );
    const source = snapshot();
    const plan = reviewLegacySnapshotInventory(source);
    expect(plan.realImportAllowed).toBe(false);
    expect(plan.tables).toContainEqual(
      expect.objectContaining({
        table: "public.whatsapp_messages",
        rowCount: 9007199254740993n,
        disposition: "mapped-scoped-evidence",
      }),
    );
    expect(plan.files[0]).toMatchObject({
      disposition: "candidate-copy",
      destinationPath:
        source.invoiceOwners[0].ownerId +
        "/" +
        source.invoiceOwners[0].id +
        ".png",
    });
    expect(plan.sealedObjects).toMatchObject([
      { id: source.objects[1].id, reason: "retained-delivery-evidence" },
    ]);
    const receipts = source.objects.map((object, i) => ({
      objectId: object.id,
      destination: i ? "sealed-private" : "candidate-private",
      bytesReadBack: object.size,
      sha256ReadBack: object.sha256,
    }));
    expect(reconcileLegacyObjectReceipts(plan, receipts)).toEqual({
      reconciledObjects: 2,
      heldFileRows: [],
      realImportAllowed: false,
    });
    expect(() =>
      reconcileLegacyObjectReceipts(plan, [
        { ...receipts[0], sha256ReadBack: "e".repeat(64) },
        receipts[1],
      ]),
    ).toThrow(/hash mismatch/);
    expect(() =>
      reconcileLegacyObjectReceipts(plan, [
        { ...receipts[0], destination: "sealed-private" },
        receipts[1],
      ]),
    ).toThrow(/provenance/);
    expect(() =>
      reconcileLegacyObjectReceipts(plan, receipts.slice(1)),
    ).toThrow(/count mismatch/);
    source.tables.pop();
    expect(() => reviewLegacySnapshotInventory(source)).toThrow(/missing/);
  });

  it("leaves WebP, shared originals, mismatched tenants and missing objects held", () => {
    for (const [kind, reason] of [
      ["webp", "unsupported-original-format-or-size"],
      ["shared", "shared-object-or-multiple-originals"],
      ["foreign", "orphan-or-cross-workspace-file-row"],
      ["missing", "missing-storage-object"],
    ]) {
      const source = snapshot();
      if (kind === "webp")
        source.fileRows[0].mime = source.objects[0].mime = "image/webp";
      if (kind === "shared") {
        source.fileRows.push({ ...source.fileRows[0], id: randomUUID() });
        source.tables.find((t) => t.table === "invoice_files")!.count = "2";
      }
      if (kind === "foreign")
        source.invoiceOwners[0].workspaceId = randomUUID();
      if (kind === "missing") source.fileRows[0].path = "missing/original.png";
      const plan = reviewLegacySnapshotInventory(source);
      expect(
        plan.files.every(
          (file) =>
            file.disposition === "hold" &&
            file.reason === reason &&
            file.destinationPath === null,
        ),
      ).toBe(true);
      expect(plan.sealedObjects).toHaveLength(2);
      const receipts = source.objects.map((o) => ({
        objectId: o.id,
        destination: "sealed-private",
        bytesReadBack: o.size,
        sha256ReadBack: o.sha256,
      }));
      expect(
        reconcileLegacyObjectReceipts(plan, receipts).heldFileRows,
      ).toEqual(source.fileRows.map((f) => f.id));
    }
  });

  it("blocks public, unknown and incomplete bucket inventories", () => {
    const source = snapshot();
    expect(() =>
      reviewLegacySnapshotInventory({
        ...source,
        buckets: [{ ...source.buckets[0], public: true }, source.buckets[1]],
      }),
    ).toThrow();
    expect(() =>
      reviewLegacySnapshotInventory({
        ...source,
        buckets: [{ ...source.buckets[0], name: "unknown" }, source.buckets[1]],
      }),
    ).toThrow();
    expect(() =>
      reviewLegacySnapshotInventory({
        ...source,
        objects: source.objects.slice(1),
      }),
    ).toThrow(/count mismatch/);
  });
});
