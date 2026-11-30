# Historical WhatsApp privacy aliases

Run the audit on a disposable copy of the **legacy** database after applying the history-retention migration. The audit is read-only and is separate from the application rollout. It uses the canonical aliases from the local admission diagnostic and scopes candidates to the workspace that retained them.

```sh
node scripts/audit-whatsapp-private-aliases.mjs < approved-workspace-and-aliases.json
```

The input object has `workspaceId` and an `aliases` array, for example `["identifier:review"]`. Configure the usual PostgreSQL connection environment to point at the disposable database. Output contains source hashes, requested aliases, counts of other projected keys and the types of matching structured records. Keep the input and output local.

1. Review the projected sources for the reported hashes against the original QA history and independent evidence. A typed witness is a reason to retain the alias. Also check historical quotes and records that have since been removed. A missing witness does not prove a false positive.
2. Record the exact workspace, source hash, reason and reviewer for each approved deletion. For sources projecting other keys, preserve those keys or leave the source in place. Keep an access-controlled copy of the exact source rows for rollback.
3. On the disposable copy, remove only the reviewed rows from `whatsapp_private_invoice_terms`. The existing table triggers maintain the derived index and workspace capture cache. Re-run admission on the same rendered review and verify that genuine foreign fields still fail admission.
4. Have a database operator recheck the manifest and current evidence immediately before any separately approved production cleanup. Keep the manifest, rollback rows and verification report together. This script has no write mode.
