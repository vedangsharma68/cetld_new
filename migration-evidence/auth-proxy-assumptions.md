# Next authentication and authorization

Clerk owns sign-up, sign-in, email verification, and session revocation. Set
`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and
`CLERK_WEBHOOK_SIGNING_SECRET` for the candidate Clerk instance. Set `APP_URL`
to the allowed app origin. Configure email and sign-in providers in Clerk.
Set Clerk's **Access mode** to **Open** for self-service signup and keep
primary email verification enabled. The public `/signup` route lets a
verified user create a new workspace. Joining an existing workspace requires
its own invitation.

Use a domain you control for a production Clerk instance, following
[Clerk's Vercel deployment guide](https://clerk.com/docs/guides/development/deployment/vercel).
Use the production instance's keys and webhook and set `APP_URL` to that
domain's origin before exercising sign-in and signup.

`src/proxy.ts` verifies Clerk sessions and redirects signed-out dashboard
visitors to `/login`. Server handlers check the Clerk user and session against
the application database. `GET /api/health` requires an active signed-in user
and returns 401 when signed out. The hosted WhatsApp worker health route
requires its worker bearer secret.

The database owns application UUIDs, roles, memberships, and authorization.
An administrator's ban request sets `clerk_ban_pending` before calling Clerk.
If Clerk is unavailable, retry the same ban as an administrator. Pending,
confirmed Clerk bans, and unexpired legacy bans block app access, owner
WhatsApp intake, queued owner work, and reminders that depend on the owner.
Signed `STOP` still records a phone opt-out. Confirming the ban records
`clerk_banned` and clears the pending flag.

## Identity sync and invitation claims

Set the Clerk user's backend `external_id` to the existing application UUID
before its first app sign-in. The verified primary email must match the
existing application email. An unmatched binding grants no access and creates
no user or workspace. A new Clerk user without a migration binding can sign up
and create an owned workspace after verifying their email.

The Clerk webhook verifies its signature, records the delivery ID, and
applies the identity update in one transaction. Tied update timestamps are
reconciled with Clerk's current user record. If the lookup or persistence
fails, the delivery receives a retryable failure without a receipt. A signed
ban with a failed lookup also sets a pending block on the linked account.
Successful reconciliation clears the webhook's pending block and applies
Clerk's current ban state.

Workspace invitations bind a code digest to a verified email and an explicit
workspace. Expired, revoked, or legacy unscoped invitations return 404. Issue
a new scoped code for the intended workspace when access is required.

The server database connection requires target-schema ownership or an
explicitly provisioned role that can bypass target RLS. Keep it server-side.
See the [isolated handshake checklist](isolated-handshake-checklist.md).
