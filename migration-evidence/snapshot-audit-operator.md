# Read-only snapshot inventory and candidate reconciliation

This documents the earlier snapshot-transfer rehearsal. The active release uses the [clean-slate runbook](cutover-runbook.md) and [read-only wipe counts](legacy-wipe-plan.md).

Run the commands from the candidate checkout with its locked dependencies installed. Use credentials from the operator’s secret store and save the reports to a restricted directory. The reports contain aggregate counts and SHA-256 checksums, plus schema, table and bucket names. Keep even these reports out of the repository.

## 1. Inventory the legacy source

1. Set `CETLD_LEGACY_INVENTORY_DSN` to the established legacy PostgreSQL read connection. Use an existing identity that can see all in-scope rows, including private tables and the storage catalog. The command opens a repeatable-read, read-only transaction and fails if row security would silently filter records. It enforces TLS verification for remote databases. If your established connection requires a private root CA, set `NODE_EXTRA_CA_CERTS` to the approved certificate bundle before running Node. Supply a direct or session-pooler DSN without query parameters.
2. To include object-byte checksums, set `CETLD_LEGACY_STORAGE_READ_TOKEN` to an existing credential authorized to read the private buckets. Set `CETLD_LEGACY_STORAGE_API_KEY` if the gateway key differs from the bearer credential. The Storage origin defaults to the same Supabase project as the database. If you set `CETLD_LEGACY_STORAGE_ORIGIN` explicitly, it must match that project. The command uses authenticated GET with redirects disabled. With the Storage variables unset, the bucket report covers the catalog only.
3. Run the following in the approved read window. The commands scan whole tables and can read every private object when byte checks are enabled. Keep the source quiescent for a cutover-grade capture. PostgreSQL rows share a single snapshot, and the independent object reads are followed by a catalog and file-link recheck.

```sh
umask 077
node --import tsx scripts/migration/read-legacy-snapshot.ts > legacy-audit.json
```

The inventory covers application tables in `app` and `public`, `auth.users` and `auth.identities`, and buckets and objects in the Storage catalog. It reports missing and unexpected relations against the [74-table baseline](legacy-snapshot-inventory.md). Each table proof gives an exact count and a SHA-256 of sorted, newline-terminated row digests. PostgreSQL hashes complete rows as JSONB, so numeric values are never converted through JavaScript. The separate column checksum covers names, types, defaults and column flags. Retain the same database major version and audit code when comparing raw fingerprints across captures.

Each bucket reports its settings checksum and a count and checksum of catalog entries. With byte reads enabled, the bucket also reports a count and checksum over object paths, lengths and independently computed content hashes. A failed read leaves that bucket’s byte checksum unset. Storage access timestamps are excluded from the catalog digest because reads can change telemetry. Review existing provider access logging and metadata handling when deciding whether to enable byte reads during a live audit.

Exit code `0` means the inventory completed. Exit code `2` preserves the JSON and flags schema inventory drift or an incomplete requested byte read. Exit code `1` means the audit failed. Review the file holds even on exit `0`.

## 2. Reconcile a throwaway candidate

Set `CETLD_CANDIDATE_AUDIT_DSN` to the candidate PostgreSQL read connection and `CETLD_CANDIDATE_AUDIT_PROJECT` to the exact throwaway Supabase project ref. Use `loopback` for a database named `cetld_workers_test` or `cetld_snapshot_audit_test` at `127.0.0.1`. For a hosted candidate with original files, set `CETLD_CANDIDATE_STORAGE_READ_TOKEN` and, if needed, `CETLD_CANDIDATE_STORAGE_API_KEY` and `CETLD_CANDIDATE_STORAGE_ORIGIN` for that same project. The native synthetic fixture can verify bytes stored in its PostgreSQL file table.

```sh
umask 077
node --import tsx scripts/migration/reconcile-candidate-snapshot.ts legacy-audit.json > candidate-reconciliation.json
```

The comparator reads the saved legacy report and the already-populated candidate. Use the same dataset on both sides for a meaningful match. For an offline rehearsal, collect a report from a synthetic legacy fixture and compare it with the synthetic import. A report from live legacy data will show differences against an unrelated synthetic import. Keep live records on the legacy side under the current rehearsal rules.

- `comparisons` checks the supported mappings for identity and Google provider bindings, customers and workspaces, settings and business records, financial and audit tables, and invoice originals. The financial comparison uses exact PostgreSQL decimals and detects a one-cent discrepancy even beyond JavaScript’s safe integer range. Timestamp comparisons use the stored precision.
- `candidateTables`, `sourceBuckets` and `candidateBuckets` retain independent counts and fingerprints for inspection. Source and destination use different object keys and storage metadata, so the original-file comparison matches the mapped owner, workspace, invoice, file name, type, length and content hash. A hosted candidate without a file-ID provenance ledger leaves nonempty legacy file IDs unverified.
- `heldTables`, `legacyDrift`, `bucketIssues` and file holds surface missing evidence, including nonempty operational tables outside the agreed mappings, the legacy delivery archive, orphaned objects and unavailable byte proofs. Resolve or separately account for those before signing a future cutover.

Exit code `0` means the report’s required checks matched with no holds. Exit code `2` means the JSON lists mismatches, missing proof or holds. Exit code `1` means the report could not be evaluated. Neither command imports rows, creates grants, switches traffic, or calls identity, accounting, or WhatsApp providers. The reports supplement the [cutover and rollback runbook](cutover-runbook.md).
