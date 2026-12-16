import { readFile } from "node:fs/promises";
import { reconcileCandidateAudit } from "./snapshot-audit";
import { reportAuditFailure, SnapshotAuditError } from "./snapshot-audit-core";

try {
  const [inventory, ...extra] = process.argv.slice(2);
  const dsn = process.env.CETLD_CANDIDATE_AUDIT_DSN;
  const project = process.env.CETLD_CANDIDATE_AUDIT_PROJECT;
  if (!inventory || extra.length || !dsn || !project)
    throw new SnapshotAuditError(
      "Supply one legacy report and set the candidate DSN and explicit throwaway project",
    );
  let report: unknown;
  try {
    report = JSON.parse(await readFile(inventory, "utf8"));
  } catch {
    throw new SnapshotAuditError("Cannot read the legacy inventory JSON");
  }
  const result = await reconcileCandidateAudit(report, dsn, project, {
    storage: {
      token: process.env.CETLD_CANDIDATE_STORAGE_READ_TOKEN,
      apiKey: process.env.CETLD_CANDIDATE_STORAGE_API_KEY,
      origin: process.env.CETLD_CANDIDATE_STORAGE_ORIGIN,
    },
  });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.status !== "matched") process.exitCode = 2;
} catch (error) {
  reportAuditFailure(error);
}
