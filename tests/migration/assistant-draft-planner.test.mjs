import assert from "node:assert/strict";
import test from "node:test";
import { AIProvider, CF_PRIMARY_MODEL } from "../../ai/provider.mjs";
import { createAssistantDraftPlanner } from "../../src/server/modules/assistant/assistant-draft-planner.ts";

const message =
  "Prepare an unlinked invoice draft SYNTHETIC-DRAFT for INR 9007199254740993.01 due 2027-01-14";
const draft = {
  invoiceNumber: "SYNTHETIC-DRAFT",
  amount: "9007199254740993.01",
  currency: "INR",
  dueDate: "2027-01-14",
};
const requestId = "ddf1aac9-de71-4b4a-8eb4-45ff7ac778ca";
const primary = "22222222-2222-4222-8222-222222222222";
const owner = "11111111-1111-4111-8111-111111111111";
const foreign = "33333333-3333-4333-8333-333333333333";

function mockTransport(reply, { finishReason = "stop" } = {}) {
  const requests = [];
  const provider = new AIProvider({
    primaryModel: CF_PRIMARY_MODEL,
    fallbackModel: null,
    cfAccountId: "synthetic-only",
    cfApiToken: "synthetic-only",
    geminiApiKey: "",
    openRouterApiKey: "",
    zenApiKey: "",
    maxAttempts: 1,
    logger: { info() {}, warn() {}, error() {} },
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).hostname, "api.cloudflare.com");
      const payload = JSON.parse(init.body);
      assert.equal(payload.messages.length, 2);
      assert.equal(payload.messages[0].role, "system");
      assert.deepEqual(payload.messages[1], { role: "user", content: message });
      assert.equal(Object.hasOwn(payload, "tools"), false);
      requests.push(payload);
      return Response.json({
        choices: [{ finish_reason: finishReason, message: { content: reply } }],
      });
    },
  });
  return { plan: createAssistantDraftPlanner(provider), requests };
}

test("existing provider wrapper extracts exact draft fields with a mocked transport", async () => {
  const { plan, requests } = mockTransport(
    JSON.stringify({ action: "draft_invoice", draft }),
  );
  assert.deepEqual(await plan(message), draft);
  assert.equal(requests.length, 1);
});

test("planner output cannot introduce amounts, recipients, confirmation, or execution", async () => {
  const rejected = [
    {
      action: "draft_invoice",
      draft: { ...draft, amount: "9007199254740993" },
    },
    { action: "draft_invoice", draft: { ...draft, amount: "1" } },
    { action: "draft_invoice", draft: { ...draft, dueDate: "2027-01-15" } },
    {
      action: "draft_invoice",
      draft: { ...draft, invoiceNumber: "SYNTHETIC" },
    },
    { action: "draft_invoice", draft: { ...draft, customerId: primary } },
    { action: "draft_invoice", draft, confirmed: true },
    { action: "send_invoice", draft },
  ];
  for (const response of rejected) {
    const { plan } = mockTransport(JSON.stringify(response));
    await assert.rejects(() => plan(message), {
      code: "ASSISTANT_DRAFT_UNAVAILABLE",
    });
  }
  const partial = mockTransport(
    JSON.stringify({ action: "draft_invoice", draft }),
    { finishReason: "length" },
  );
  await assert.rejects(() => partial.plan(message), {
    code: "ASSISTANT_DRAFT_UNAVAILABLE",
  });
});

test(
  "isolated service saves a model proposal and creates exactly one draft only on confirmation",
  {
    skip: process.env.CETLD_ASSISTANT_DB_PROOF !== "1",
  },
  async () => {
    assert.equal(process.env.APP_ENV, "test");
    const target = new URL(process.env.DATABASE_URL);
    assert.equal(target.hostname, "127.0.0.1");
    assert.equal(target.port, "6543");
    const { createAssistantProposalService } =
      await import("../../src/server/modules/assistant/assistant-proposals.service.ts");
    const { sql } = await import("../../src/server/db/client.ts");
    try {
      const { plan, requests } = mockTransport(
        JSON.stringify({ action: "draft_invoice", draft }),
      );
      const service = createAssistantProposalService(plan);
      const input = {
        action: "plan",
        workspaceId: primary,
        requestId,
        message,
      };
      await assert.rejects(() => service.act(foreign, input), {
        statusCode: 404,
      });
      assert.equal(requests.length, 0);
      const pending = await service.act(owner, input);
      assert.equal(pending.state, "pending");
      assert.equal(pending.source, "model");
      assert.equal((await service.act(owner, input)).id, pending.id);
      assert.equal(requests.length, 1);
      const count = async () =>
        (
          await sql`select count(*)::int as n from invoices
      where workspace_id = ${primary} and invoice_number = ${draft.invoiceNumber}`
        )[0].n;
      assert.equal(await count(), 0);
      const confirmation = {
        action: "confirm",
        workspaceId: primary,
        proposalId: pending.id,
        confirmed: true,
      };
      const [first, second] = await Promise.all([
        service.act(owner, confirmation),
        service.act(owner, confirmation),
      ]);
      assert.equal(first.state, "confirmed");
      assert.equal(first.invoiceId, second.invoiceId);
      assert.equal(await count(), 1);
      const [invoice] =
        await sql`select amount::text, financial_status, issued_at from invoices
      where workspace_id = ${primary} and id = ${first.invoiceId}`;
      assert.deepEqual(invoice, {
        amount: draft.amount,
        financial_status: "draft",
        issued_at: null,
      });

      const expired = await service.act(owner, {
        action: "prepare",
        workspaceId: primary,
        requestId: "ec584d50-e779-422f-a1c9-9721c9f21a76",
        draft: { ...draft, invoiceNumber: "SYNTHETIC-EXPIRED" },
      });
      await sql`update assistant_draft_proposals set expires_at = clock_timestamp() - interval '1 minute'
      where workspace_id = ${primary} and id = ${expired.id}`;
      await assert.rejects(
        () => service.act(owner, { ...confirmation, proposalId: expired.id }),
        { code: "PROPOSAL_CLOSED" },
      );
      assert.equal(
        (await service.list(owner, primary)).find(
          (row) => row.id === expired.id,
        )?.state,
        "expired",
      );
    } finally {
      await sql.end();
    }
  },
);
