# Legacy snapshot inventory and disposition

This inventory covers the **74 application-owned relations and identity tables** in the retained source baseline. The list was checked against repository schema evidence and retained migrations. The current production inventory, row counts and bytes must be collected independently during an authorized freeze. This rehearsal used synthetic manifests.

| Disposition | Required handling |
|---|---|
| Mapped core | Preserve original primary and foreign keys, ownership, verified auth bindings, deletion state, timestamps and exact decimal and bigint strings. Preserve financial status separately from file upload status. `auth.identities` maps supported identities under the auth planner. In-flight email and phone changes, unsupported providers and mismatches block the account and its dependants. |
| Mapped scoped evidence | Verify owner or customer scope, category/revocation evidence, global and workspace suppressions, and original queue IDs, provider references, attempts and timestamps. Keep older messages and inbound bodies in sealed history. Ambiguous, accepted or in-flight work stays held. A retained ID must never enter the runnable queues through replay. |
| Sealed history candidate | Copy losslessly with scope, primary key and cryptographic digest into a restricted, encrypted archive after retention and access review. Rehearse recovery from that archive. Expired and consumed credentials or permits remain inert. An active invite, proposal, media item or verification that still affects behavior keeps the cutover blocked until resolved or explicitly mapped. |
| Rebuild and compare | Preserve the source tables as restricted evidence. Rebuild indexes and capture projections from verified, same-scope canonical sources. Match the reviewed admission revision and compare the full allow/deny corpus, including two tenants with similar values. Keep sending paused through any mismatch. A cache row by itself grants no authority. |
| Protected state blocker | Preserve row IDs, scope, event and proof references, exact lifecycle state, and dependencies in sealed evidence. Map and reconcile required behavior or resolve the active work on the authoritative side. Provider origin, consent, reminder approval, claims, idempotency and delivery receipts need independent sign-off. Empty tables still require policy and replay disposition. |

## Known tables

| Table | Disposition |
|---|---|
| `app.accounting_connection_epochs` | protected state blocker |
| `app.accounting_invoice_admissions` | protected state blocker |
| `app.accounting_refresh_permits` | sealed history candidate |
| `app.first_party_reminder_button_events` | protected state blocker |
| `app.first_party_reminder_dispatches` | protected state blocker |
| `app.first_party_reminder_receipt_events` | protected state blocker |
| `app.first_party_reminder_templates` | protected state blocker |
| `app.invoice_lifecycle_write_context` | sealed history candidate |
| `app.invoice_total_correction_context` | sealed history candidate |
| `app.offline_invoice_businesses` | protected state blocker |
| `app.private_dispatch_alias_cache` | rebuild and compare |
| `app.private_dispatch_customer_parties` | rebuild and compare |
| `app.private_dispatch_global_keys` | rebuild and compare |
| `app.private_dispatch_index_state` | rebuild and compare |
| `app.private_dispatch_raw_edges` | rebuild and compare |
| `app.private_dispatch_sources` | rebuild and compare |
| `app.private_dispatch_witnesses` | rebuild and compare |
| `app.private_invoice_canonical_inputs` | rebuild and compare |
| `app.private_invoice_capture_epochs` | rebuild and compare |
| `app.private_invoice_capture_state` | rebuild and compare |
| `app.reminder_approvals` | protected state blocker |
| `app.reminder_delivery_evaluations` | protected state blocker |
| `app.signup_invites` | sealed history candidate |
| `app.test_invoice_creations` | sealed history candidate |
| `app.whatsapp_service_deliveries` | protected state blocker |
| `app.zoho_capture_completion` | protected state blocker |
| `app.zoho_capture_write_context` | sealed history candidate |
| `app.zoho_customer_origins` | protected state blocker |
| `app.zoho_export_operations` | protected state blocker |
| `app.zoho_invoice_origins` | protected state blocker |
| `auth.identities` | mapped core |
| `auth.users` | mapped core |
| `public.ai_provider_health` | sealed history candidate |
| `public.business_records` | mapped core |
| `public.cetld_accounting_connections` | protected state blocker |
| `public.cetld_accounting_oauth_states` | sealed history candidate |
| `public.cetld_accounting_sync_records` | protected state blocker |
| `public.cetld_core_automation_delivery_claims` | protected state blocker |
| `public.cetld_core_automation_events` | protected state blocker |
| `public.cetld_core_automation_messages` | protected state blocker |
| `public.customers` | mapped core |
| `public.invoice_correction_audits` | mapped core |
| `public.invoice_files` | mapped core |
| `public.invoice_lifecycle_proposals` | protected state blocker |
| `public.invoice_number_sequences` | mapped core |
| `public.invoice_reopening_proposals` | mapped core |
| `public.invoices` | mapped core |
| `public.owner_assistant_proposals` | protected state blocker |
| `public.owner_assistant_token_receipts` | sealed history candidate |
| `public.owner_assistant_turns` | sealed history candidate |
| `public.payment_reversals` | mapped core |
| `public.payments` | mapped core |
| `public.profiles` | mapped core |
| `public.whatsapp_consents` | mapped scoped evidence |
| `public.whatsapp_conversation_turns` | sealed history candidate |
| `public.whatsapp_direct_write_receipts` | protected state blocker |
| `public.whatsapp_global_suppressions` | mapped scoped evidence |
| `public.whatsapp_inbound_events` | mapped scoped evidence |
| `public.whatsapp_inbound_media` | sealed history candidate |
| `public.whatsapp_invoice_update_claims` | protected state blocker |
| `public.whatsapp_messages` | mapped scoped evidence |
| `public.whatsapp_owner_action_receipts` | protected state blocker |
| `public.whatsapp_owner_contact_recovery` | sealed history candidate |
| `public.whatsapp_owner_verifications` | mapped scoped evidence |
| `public.whatsapp_pending_actions` | protected state blocker |
| `public.whatsapp_private_invoice_backfill` | rebuild and compare |
| `public.whatsapp_private_invoice_terms` | rebuild and compare |
| `public.whatsapp_provider_memory` | sealed history candidate |
| `public.whatsapp_suppressions` | mapped scoped evidence |
| `public.whatsapp_workspace_data_proposals` | protected state blocker |
| `public.workspace_ai_settings` | mapped core |
| `public.workspace_members` | mapped core |
| `public.workspace_settings` | mapped core |
| `public.workspaces` | mapped core |

## Managed platform inventory

- Inventory all schemas and classify every relation, view, trigger, function, role grant, RLS policy, extension and scheduled job against the reviewed baseline. The table list above covers application ownership. Record Supabase-managed Auth and Storage objects separately with their platform version and preservation procedure. Unexpected application relations, views exposing private data, unknown schedulers and new policies require review before eligibility.
- Record Auth provider and callback settings, session policies, identities, account verification and active recovery flows. Preserve trusted account identities and force fresh sessions at cutover. Review Auth-managed sessions, refresh tokens, identities outside the supported set, MFA and recovery state as platform records. Keep secrets, hashes and temporary tokens in the restricted export or their existing secret manager.
- Record the storage bucket IDs, bucket visibility, MIME allowlists, object versions, exact byte lengths and independently computed SHA-256 hashes. Cross-check `storage.objects`, the actual object listing and `public.invoice_files`. Inspect inbound media and delivery payload references separately. The retained buckets are `invoice-files` and `whatsapp-delivery-private`. An unexpected bucket or a public bucket blocks the manifest.
- Inventory callback account IDs, webhook routing, admission revision, template catalog versions, retry schedules, DB jobs and external effect providers. Archive configuration references and rotation procedures. Provider credentials stay in their authorized secret store.

## Originals and unsupported files

| Source finding | Required handling |
|---|---|
| One verified PDF, JPEG or PNG per invoice, at most 10 MiB | Resolve the canonical owner and invoice through workspace and invoice IDs. Preserve the original file row ID, filename and provenance. Copy the unchanged bytes only to the new private `invoices` bucket under `<owner UUID>/<invoice UUID>.<ext>`. Re-read the object by that path and compare MIME signature, byte length and SHA-256 before marking the pointer uploaded. Verify access from the owning workspace and denial from a second workspace. |
| Unsupported media, including WebP, unsupported names or keys, oversize originals, or uncertain media signatures | Preserve exact source bytes and metadata under an encrypted archive key derived from the original object ID. Leave the invoice file pointer held. Review a supported handling path and verify owner recovery. Preserve the original even if a separately approved derivative is later added. |
| Multiple originals for one invoice or one object referenced by multiple rows | Retain every row, relation and SHA-256. Use an explicit multi-original or shared-object policy and review ownership for every reference. A sole candidate original cannot be selected by arrival date or array order. |
| Missing object, mismatched MIME or size, orphan invoice ID or cross-workspace path | Hold the file row and every related object. Reconcile the discrepancy against the frozen source and a verified backup. A missing original, unresolved reference, or unreadable backup blocks the affected cutover scope. |
| Unreferenced originals or `whatsapp-delivery-private` objects | Preserve the independent inventory in a sealed archive under its retention policy. Reconcile it with inbound, receipt, and delivery IDs. Never expose it as an invoice attachment or release a waiting message from file metadata. |

`reviewLegacySnapshotInventory` requires a complete authored table and bucket manifest, rejects drift, and produces one disposition per table, file row and physical object. `reconcileLegacyObjectReceipts` checks signed-off read-back receipts for the expected target or sealed archive, exact byte lengths and hashes. A matched archive receipt preserves the object and leaves held invoice references visible for resolution. Neither result authorizes a real import.

[Table baseline](../scripts/migration/expected-legacy-tables.ts) · [Inventory validator](../scripts/migration/legacy-snapshot-inventory.ts) · [Cutover runbook](cutover-runbook.md)
