# Assistant draft review

The web thread keeps the existing Next ledger summaries and adds owner-scoped invoice draft proposals. The review card shows the invoice number or assignment behavior, exact amount, and due date. The draft remains unlinked. An explicit confirmation creates it through the same transaction-aware invoice creation path as the ledger. Canceling or expiring a proposal leaves the invoice ledger untouched. Retrying a confirmation returns the same invoice. The confirmed result links to invoice detail. The Next draft lane has one open proposal per workspace and its own history. Ledger creation and Assistant confirmation invalidate the invoice list after canceling reads that began before the save. The browser regression holds the stale response until a fresh read succeeds.

The provider proof passes synthetic natural language through the existing `AIProvider` with injected HTTP replies and a single allowed draft intent. It provides neither ledger context nor an execution tool. The model may prepare a shape for review. An explicit user confirmation is still required through the server. The app has no configured planner. A free-form attempt returns a service-unavailable error before any provider request.

Full Assistant parity still needs a permitted model route and an owner-scoped adapter for the legacy conversation, proposal, token, and private-memory records. The draft lane does not import old turns, share the legacy cross-channel approval slot, or confirm payments, reminders, edits, or sends. See [legacy route](../ai/routes.mjs) and [private chat boundary](../ai/private-chat.mjs).

## Review and preview lane

Keep the candidate on the local `local/cetld-legacy-ui-integration-20261211` branch until a remote lane is verified. Draft PR [#217](https://github.com/vedangsharma68/cetld_new/pull/217) was observed at `0259d2010061846bda79c2f6bab7296bd0ea0cb3`. The checkout disables Git deployments and has no cron entries, but GitHub recorded a [completed Vercel deployment](https://vercel.com/vedang9/cetld-next/3AodXJqrPtbCjHMqAD9MVGiTENKM) on that PR. Those facts do not establish that a candidate push has no deployment effects.

The public alias was independently verified at deployment `dpl_afsefCgbnkniwAuV8kt6fcL2Ciqq`, SHA `1d8ea4dc37d3e78f0018afcc17b3b1a75ef3353c`, ref `rc/legacy-mobile-strip-20261207`. Use a protected non-production preview on the isolated test project only after verifying the project mapping, alias assignment, database and Clerk isolation, and disabled outbound configuration. The preview entry is `/assistant?workspaceId=<synthetic-owner-workspace-id>`. No hosted copy of this candidate was verified and no remote mutation was attempted.

## Local verification

Run the provider transport proof with `node --conditions=react-server --import tsx --test tests/migration/assistant-draft-planner.test.mjs`. When the disposable migration database and synthetic fixtures are already available, set `CETLD_ASSISTANT_DB_PROOF=1` to include the service and database assertions. The database test checks for the loopback fixture target before opening a connection. Run `npm run test:e2e -- assistant-proposals.spec.ts` through the existing synthetic Playwright harness for the browser review, confirmation, cancellation, and workspace checks.
