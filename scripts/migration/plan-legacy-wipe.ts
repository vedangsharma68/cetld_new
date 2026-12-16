import { readFile } from "node:fs/promises";
import {
  compareWipeCounts,
  readWipeCounts,
  summarizeWipeCounts,
} from "./legacy-wipe-counts";
import { reportAuditFailure, SnapshotAuditError } from "./snapshot-audit-core";

try {
  const [mode, report, ...extra] = process.argv.slice(2);
  const dsn = process.env.CETLD_LEGACY_WIPE_DSN;
  const project = process.env.CETLD_LEGACY_WIPE_PROJECT;
  if (
    !dsn ||
    !project ||
    extra.length ||
    !((mode === "before" && !report) || (mode === "after" && report))
  )
    throw new SnapshotAuditError(
      "Set the legacy wipe DSN and project, then select before or after <before.json>",
    );

  let before: unknown;
  if (mode === "after") {
    try {
      before = JSON.parse(await readFile(report, "utf8"));
    } catch {
      throw new SnapshotAuditError("Cannot read the before-wipe count report");
    }
  }
  const current = await readWipeCounts(dsn, project);
  const result = mode === "after" ? compareWipeCounts(before, current) : null;
  const checks = summarizeWipeCounts(current);
  process.stdout.write(
    JSON.stringify(
      result ?? { counts: current, checks, executionAuthorized: false },
      null,
      2,
    ) + "\n",
  );
  if (
    result
      ? !result.countsVerified
      : checks.missingTables.length ||
        checks.unreviewedTables.length ||
        checks.missingBuckets.length ||
        checks.unreviewedBuckets.length ||
        checks.storageCountsDisagree
  )
    process.exitCode = 2;
} catch (error) {
  reportAuditFailure(error);
}
