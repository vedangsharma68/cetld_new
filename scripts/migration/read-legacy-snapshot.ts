import { collectLegacyAudit } from "./snapshot-audit";
import { reportAuditFailure, SnapshotAuditError } from "./snapshot-audit-core";

try {
  if (process.argv.length !== 2 || !process.env.CETLD_LEGACY_INVENTORY_DSN)
    throw new SnapshotAuditError(
      "Set CETLD_LEGACY_INVENTORY_DSN and run without arguments",
    );
  const report = await collectLegacyAudit(
    process.env.CETLD_LEGACY_INVENTORY_DSN,
    {
      storage: {
        token: process.env.CETLD_LEGACY_STORAGE_READ_TOKEN,
        apiKey: process.env.CETLD_LEGACY_STORAGE_API_KEY,
        origin: process.env.CETLD_LEGACY_STORAGE_ORIGIN,
      },
    },
  );
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (
    report.drift.missing.length ||
    report.drift.unexpected.length ||
    report.storage.holds["object-byte-read-failed"]
  )
    process.exitCode = 2;
} catch (error) {
  reportAuditFailure(error);
}
