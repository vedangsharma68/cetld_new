# Legacy wipe plan and before/after proof

This change delivers a read-only planner for retiring the dedicated legacy project. Deletion and project decommissioning are separate operations requiring explicit authorization for the exact legacy project and an independent review. No legacy rows, files, accounts, provider receipts or consents go into the new backend.

## 1. Capture counts and review scope

1. In the authorized read window, use a read credential that can see all in-scope rows. Set `CETLD_LEGACY_WIPE_DSN` to the direct or session-pooler PostgreSQL DSN and `CETLD_LEGACY_WIPE_PROJECT` to the exact legacy Supabase project ref. The command requires TLS with certificate verification for hosted connections. For a self-contained rehearsal use the literal loopback database `cetld_legacy_wipe_test` and project value `loopback`. Keep the new project's credentials out of the wipe session.
2. Freeze the [legacy writers and workers](cutover-runbook.md#2-pause-and-drain-legacy). Store the report in a restricted location and record its checksum and the exact project, repo commit, scopes and freeze watermark in the signed approval.

```sh
umask 077
node --import tsx scripts/migration/plan-legacy-wipe.ts before > legacy-wipe-before.json
```

3. Review the exact per-table counts for `app`, `public`, `auth` and `storage` and the per-bucket object counts. Verify that the sum of all bucket inventories equals the storage catalog total. `clear` means the reviewed data must reach zero. `service-metadata` means service configuration and migration history remain intact during the in-place wipe. A relation marked `review`, missing expected relation or bucket, unexpected bucket, public bucket, or count disagreement requires investigation before any destructive step. Foreign tables are listed for review without following their connections.
4. Independently inventory the schemas listed under `otherSchemas`. Check scheduler databases, network job buffers, secret stores, backup and restore points, PITR, logs, cached content, mail boxes, backups and exports, hosted workers, and provider-side data. List exact owners and disposition for each, including legal holds or retention. Verify the account really is dedicated to legacy. Stop for shared workspaces, projects, bucket prefixes or provider integrations until a separate scoped plan has been approved.

## 2. Author the approved execution script

1. Require exact project fingerprint, signed allowlist and frozen before-report hash, a separate destructive credential, an operator and verifier, and an elapsed rollback window. Abort on candidate project IDs, schema drift, count drift, shared ownership, unfenced worker leases, legal holds or any missing approval. A dry-run should be the default. Store any execution journal outside both databases with restricted access, using operation IDs, counts and redacted errors.
2. Freeze writes and rerun the count gate immediately before deletion. Derive and verify the foreign-key order across application and Auth schemas. Clear approved app children before deleting Auth users they reference, and record every expected cascade inside the reviewed scope. Revoke legacy application sessions and external worker keys at the approved step. Use the supported Supabase Auth administrative workflow for auth users, identities and sessions. Use the Storage service to paginate and remove approved objects, abort unfinished multipart uploads through the storage service, and independently verify the underlying object store reaches zero. Direct SQL on the Storage catalog cannot remove object bytes. Confirm provider-side sessions, callbacks and caches are retired before removing their evidence.
3. For application-owned rows, plan an explicit allowlist and child-before-parent order from the frozen foreign-key graph. Rehearse it on a disposable database with representative rows and dependent objects. Use bounded, idempotent operations and record before/count-deleted/after for each. Use transactions for application records with a mismatch abort. Keep service-managed tables, schema objects and the migration journal intact until separately authorized project retirement. A resumed execution must re-check the fence and compare its journal with current counts before touching the next scope.
4. Capture bucket lists and verify storage and provider deletion separately after any partial failure. A retry must use the original approved scope, must account for known deletion receipts and must never widen a predicate to clear an unexpected row. Record deferred retention or immutable provider copies with owners and deadlines. Require their approved dispositions before treating erasure as complete.

## 3. Verify after the approved execution

Run the verifier while the same legacy project and empty managed buckets still exist, before deleting the project or bucket definitions.

```sh
node --import tsx scripts/migration/plan-legacy-wipe.ts after legacy-wipe-before.json > legacy-wipe-after.json
```

The verifier checks project identity, table and bucket presence, zero in cleared scopes, unchanged service metadata counts, private bucket visibility, and agreement between bucket and catalog totals. `countsVerified` covers the inventoried database and catalog counts. Sign off independently on physical object deletion, provider records, other schemas, backups, exports and retention. A successful count comparison never authorizes execution.

Exit status `0` means the count checks passed for the selected stage. Status `2` leaves a report with count, coverage or drift findings. Status `1` means the audit could not be evaluated. Stop on either nonzero status and leave the legacy project fenced. Preserve only the narrowly authorized audit evidence after sign-off.
