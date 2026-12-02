# Isolated Google, SMTP and private bucket handshakes

Use a disposable candidate with synthetic tenants and credentials, a sandbox mail sink, a throwaway Supabase project, and a test-only Google OAuth client. Keep dispatch, scheduler sends and accounting effects disabled. Record the candidate Git SHA, throwaway environment identifier, checks performed and result codes. Keep credentials, session cookies, signed URLs and verification links out of shared evidence.

## 1. Google OAuth

- [ ] Set `APP_URL` to the isolated app origin and configure `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` and a sandbox-only `AUTH_SECRET`. Register the exact `<APP_URL>/api/auth/callback/google` redirect with the test client. Restrict its consent list to the designated test identities.
- [ ] Create an account through the Google signup flow with a verified test identity. Check that it opens the correct synthetic workspace. Sign out and sign in again. Confirm the same provider subject resolves to the original user and workspace without an additional account or membership.
- [ ] Cancel a test authorization and exercise a failed callback with stale state in the isolated app. Confirm neither creates a session. Verify an existing synthetic account with a matching email cannot be linked by email alone. Check that sign-out closes access to protected routes.

## 2. SMTP verification

- [ ] Configure the candidate’s `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM` for a credentialed test mail sink with external delivery disabled. Use port 465 for implicit TLS or the sandbox’s STARTTLS port, commonly 587. Check the TLS certificate and relay restriction using the sandbox connection before requesting a message.
- [ ] Request email signup for an unused synthetic recipient in the sink’s test domain. Confirm the candidate sends exactly one message into the sink and the verification link uses the isolated `APP_URL`. Confirm pending sign-in fails. Open the captured link and submit the chosen password. Verify sign-in and workspace membership after confirmation.
- [ ] Try a wrong password, a replayed link, and a deliberately expired token in the isolated environment. Verify none grants or changes access. Test missing SMTP settings or a refused sandbox connection and confirm the app returns its safe email-unavailable response.

## 3. Private invoice bucket

- [ ] Confirm the app’s `SUPABASE_URL` and server-only `SUPABASE_SERVICE_ROLE_KEY` refer to the throwaway project. Confirm the `invoices` bucket is private, has a 10 MiB size limit and permits PDF, JPEG and PNG for supported originals.
- [ ] In the candidate app, create a synthetic invoice and upload a known PDF using its signed upload flow. Confirm the upload cannot overwrite an existing file at that key. Finalize the invoice and check the scoped owner and invoice key, exact size, MIME type, PDF signature, and SHA-256 of the bytes downloaded through the app. A wrong signature or size must fail finalization. The dashboard upload path accepts PDFs. Validate JPEG and PNG originals separately with the isolated worker fixture or test bucket client.
- [ ] Request the same invoice’s download as a different synthetic workspace and while signed out. Neither should receive a signed URL. Verify anonymous access at the public object URL fails and the owner’s signed download stops working after the configured 60-second lifetime.
- [ ] Save only the test result, file size, expected and observed fixture checksum, and redacted status codes. Remove synthetic uploads and revoke temporary test credentials in the isolated environment when finished.

The [snapshot audit](snapshot-audit-operator.md) verifies counts and checksums independently of these handshakes.
