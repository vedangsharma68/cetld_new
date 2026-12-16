# Migration work in progress

Current release path is a [clean-slate cutover](cutover-runbook.md) with a [separately authorized legacy wipe](legacy-wipe-plan.md). The earlier migration checkpoints below are reference evidence.

Isolated local branch, base ff066b664d2750638e63adba8b64be1a8290c3b9. No live effect or cutover authority. Source inventory is regex-based and includes tests, not a definitive list of active browser calls.

Customers replaces students by explicit user confirmation. Legacy src/app retained under legacy for reference, not served by Next. Other legacy root handlers, scripts and tests remain temporarily for migration inventory. No claim that remaining modules are migrated.

The Next candidate runs on Node 22 in CI. Clerk owns sign-in, email verification, and sessions. The Next proxy gates dashboard pages, and server handlers enforce database authorization. Application health requires a signed-in user. See the [authentication runbook](auth-proxy-assumptions.md).

No hosted schema pull, DB migration, production user/hash export, bucket move or preview deploy has been run. Hosted database/dev project identity remains to be verified. Existing migrations include live business triggers and RLS semantics that require explicit parity tests before removal.

The active [Next validation workflow](../.github/workflows/migration-next.yml) uses synthetic Clerk sessions and disposable PostgreSQL. The [isolated handshake checklist](isolated-handshake-checklist.md) covers hosted verification.
