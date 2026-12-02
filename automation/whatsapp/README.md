# WhatsApp provider contract

Reminder automation depends on `sendReminder(input)`, where the input includes `workspaceId`, `invoiceId`, `customerId`, `to`, `body`, and `idempotencyKey`. A provider returns the IDs and status (`accepted`, `failed`, or `unknown`). Idempotency is scoped to the workspace.

Inbound normalization accepts only the provider neutral `{ events: [{ id, from, to, type, body, timestamp, context }] }` shape. The webhook verifier must resolve and pass `verifiedWorkspaceId`; values in a provider payload cannot choose a tenant. Sender and recipient must be E.164 numbers, and event counts and fields are bounded. Malformed events are rejected.

`createWhatsAppProvider({ mode })` requires an explicit mode. `mock` is deterministic and in-memory for tests. `wapi`/`meta` currently fail closed until a credentialed adapter is added, so production cannot silently send through a mock.

The Meta Cloud API integration in `cloud-outbound.mjs` is separate from the
reminder automation provider. It permits only allowlisted neutral invoice
update tests after all consent, invoice-state, business-name, and durable claim
checks. The approved reminder adapter uses the four registered utility
templates and remains limited to QA recipients behind consent, pause,
suppression, and durable dispatch checks. See
[approved reminders](../../docs/approved-whatsapp-reminders.md) for the live
proof and delivery requirements. The signed webhook in `api/whatsapp.js` records
events before acknowledgment and routes all responses through the same
allowlist and feature-flag checks.

## Offline invoice review

A confirmable review uses one WhatsApp list with **Confirm**, **Edit customer**,
**Edit date**, and **Edit amount**. Each row is signed for the current verified
owner, phone, pending action version, and expiry. An edit selection gives the
owner the existing typed correction syntax. It leaves the proposal untouched.
After a correction, the owner confirms the new version. Typed confirmation,
cancellation, and corrections also work when WhatsApp cannot deliver the list.

Dispatch checks the serialized list and plain-text fallback against the same
recipient snapshot. The snapshot keeps workspace-local restrictions and marks
fixed product copy separately at dispatch, so aliases retained by another
workspace cannot block that copy. Values in the review and dynamic customer
template parameters remain subject to the privacy gate.
