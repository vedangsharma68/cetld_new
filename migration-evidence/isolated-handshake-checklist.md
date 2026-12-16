# Isolated Clerk, Supabase TLS and private bucket handshakes

Use a disposable candidate with synthetic tenants, a Clerk development instance and a throwaway Supabase project. Keep dispatch, scheduler sends and accounting effects disabled. Record the candidate Git SHA and status codes. Keep secrets, session cookies, signed URLs and invite codes out of shared evidence.

## 1. Clerk

- [ ] Set `APP_URL` to the isolated app origin. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` for the same Clerk instance. Configure verified primary email and the intended sign-in methods in Clerk. Enable Google in Clerk if that flow is part of the rehearsal.
- [ ] Point the Clerk webhook at `/api/webhooks/clerk`, subscribe to `user.created`, `user.updated` and `user.deleted`, and set `CLERK_WEBHOOK_SIGNING_SECRET` from that endpoint. Replay a valid signed delivery and verify one application user, one profile and one owned workspace. Confirm an unsigned delivery fails.
- [ ] Sign up at `/signup`, verify the email in Clerk and confirm the new application role is `viewer`. Workspace membership is a separate permission. Confirm that the new owner can manage their own workspace.
- [ ] Seed a synthetic invitation for a verified email, storing only the SHA-256 digest of its code in `signup_invites_v2`. Populate `workspace_id`. Open `/invite?code=…` and verify the intended user gets a member binding. Verify cross-email, expired, revoked, and unscoped invite codes return 404 without consuming the code.
- [ ] Use a database admin identity to call `POST /api/v1/admin/users/{id}/ban` against a synthetic account. Confirm active Clerk sessions are revoked and existing tokens lose access. Verify owner WhatsApp intake, queued owner work, and reminders are blocked, and signed `STOP` still records a suppression. In the isolated fixture, fail Clerk after pending is committed and confirm the same checks block until the operator retries. Confirm a viewer receives 403 when attempting a ban.
- [ ] When linking an existing application user, set the Clerk user's backend `external_id` to the existing application UUID and verify that Clerk's primary verified email matches. Confirm the original UUID, role, workspaces and history stay attached. Run this binding before first sign-in for accounts being migrated. Check that an incorrect verified email leaves the original account unlinked and creates no new user or workspace.

## 2. Supabase pooler TLS

- [ ] Run the candidate with the pooler on port 6543 and `sslmode=verify-full`. The Next server and migration runner bundle the Supabase Root 2021 CA. Confirm `/api/health` returns 401 when signed out. Verify health and a scoped workspace read with an active Clerk session.
- [ ] Apply `0030_clerk_identity.sql` through the candidate's normal migration command before exercising Clerk. It removes the retired credential columns while preserving application identities, roles, workspaces and invitation records.

## 3. Private invoice bucket

- [ ] Confirm the app’s `SUPABASE_URL` and server-only `SUPABASE_SERVICE_ROLE_KEY` refer to the throwaway project. Confirm the `invoices` bucket is private, has a 10 MiB size limit and permits PDF, JPEG and PNG for supported originals.
- [ ] In the candidate app, create a synthetic invoice and upload a known PDF using its signed upload flow. Confirm the upload cannot overwrite an existing file at that key. Finalize the invoice and check the scoped owner and invoice key, exact size, MIME type, PDF signature, and SHA-256 of the bytes downloaded through the app. A wrong signature or size must fail finalization. The dashboard upload path accepts PDFs. Validate JPEG and PNG originals separately with the isolated worker fixture or test bucket client.
- [ ] Request the same invoice’s download as a different synthetic workspace and while signed out. Neither should receive a signed URL. Verify anonymous access at the public object URL fails and the owner’s signed download stops working after the configured 60-second lifetime.
- [ ] Save only the test result, file size, expected and observed fixture checksum, and redacted status codes. Remove synthetic uploads and revoke temporary test credentials in the isolated environment when finished.

The [snapshot audit](snapshot-audit-operator.md) verifies counts and checksums independently of these handshakes.
