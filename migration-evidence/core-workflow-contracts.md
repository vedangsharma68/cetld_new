# Core workflow contracts

## Candidate behavior

- `GET /api/v1/payments` returns workspace receipts and their recorded reversals. Amounts and net amounts are strings. Archived invoices retain their receipts with invoice and customer labels suppressed.
- `GET /api/v1/activity` returns invoice creation, payment and reversal events to workspace members. Reminder-approval events additionally require the current owner and an owner membership. The payload excludes phone numbers, message bodies, approval references, and payment references. Both feeds paginate with the event timestamp, kind, and ID. The cursor preserves database timestamp precision.
- `GET /api/v1/assistant` returns the twenty newest saved web summaries to the current owner. `POST /api/v1/assistant` accepts the two named ledger prompts and a request ID. It builds the answer from the same tenant-scoped totals as Overview. Reusing the request ID returns the saved answer for the same prompt.
- `GET/PATCH /api/v1/settings/automation` requires the current owner. It reads validated preferences and whether an owner number is on file. It saves follow-up and owner reply preferences separately. A changed follow-up preference blocks queued work and pauses affected invoices in the same transaction. Handoffs and uncertain receipts remain available for review.

## Legacy Assistant contract still required

The existing legacy web service reads its authorized conversation via `GET /api/ai?action=assistant-history`. The response contains turns, a pending proposal, and a pending summary. `POST /api/ai?action=assistant` accepts a free-form message. The owner flow uses server-stored history in place of browser-supplied history. See [legacy route](../ai/routes.mjs), [owner conversation adapter](../ai/owner-conversation.mjs), and [private chat provider boundary](../ai/private-chat.mjs).

The adapter depends on the legacy `owner_assistant_history`, `owner_assistant_append`, proposal, and decision RPCs, together with private-memory provenance and token receipts. The Next summaries table does not model those records or recover old turns. Full chat requires a Clerk-authorized, owner-scoped Next mapping for those records, the private-memory and proposal boundaries, and a separately approved model provider contract. Use synthetic data and injected test providers while developing those pieces.

## Release dependencies

Owner reply and follow-up forms persist preferences and pause existing scheduled work. Applying the settings in a live bot, number verification and routing, live dispatch, and accounting connections require separate end-to-end verification and authorization. The local migration was exercised on disposable Postgres only. Hosted Clerk, private storage, and real iPhone Safari still need verification on the exact isolated candidate before any public alias change.
