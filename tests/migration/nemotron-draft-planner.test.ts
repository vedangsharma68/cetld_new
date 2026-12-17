import { expect, it, vi } from "vitest";
import { createNemotronDraftPlanner } from "@/server/modules/assistant/nemotron-draft-planner";

const prompt =
  "Prepare an unlinked invoice draft TEST-01 for INR 9007199254740993.01.";
const draft = {
  invoiceNumber: "TEST-01",
  amount: "9007199254740993.01",
  currency: "INR",
  dueDate: null,
};

function completion(amount: string) {
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            action: "draft_invoice",
            draft: { ...draft, amount },
          }),
        },
      },
    ],
  });
}

it("sends only the draft prompt to the pinned free Nemotron endpoint", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => completion(draft.amount));
  const plan = createNemotronDraftPlanner("fixture-key", fetchMock);

  await expect(plan(prompt)).resolves.toEqual(draft);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, request] = fetchMock.mock.calls[0]!;
  expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(request).toMatchObject({
    redirect: "error",
    headers: { Authorization: "Bearer fixture-key" },
  });
  const payload = JSON.parse(String(request?.body));
  expect(payload).toMatchObject({
    model: "nvidia/nemotron-3.5-super-vl:free",
    messages: [
      { role: "system", content: expect.any(String) },
      { role: "user", content: prompt },
    ],
    provider: {
      only: ["nvidia"],
      allow_fallbacks: false,
      data_collection: "deny",
      zdr: true,
    },
  });
  expect(payload).not.toHaveProperty("tools");
  expect(payload).not.toHaveProperty("user");
});

it("rejects model-invented amounts and hides provider error bodies", async () => {
  const inventedAmount = createNemotronDraftPlanner("fixture-key", async () =>
    completion("500.00"),
  );
  await expect(inventedAmount(prompt)).rejects.toMatchObject({
    code: "ASSISTANT_DRAFT_UNAVAILABLE",
  });
  const unavailable = createNemotronDraftPlanner("fixture-key", async () =>
    Response.json({ error: "internal provider detail" }, { status: 429 }),
  );
  await expect(unavailable(prompt)).rejects.toMatchObject({
    code: "ASSISTANT_MODEL_ERROR",
    message: "Free-form draft planning is temporarily unavailable.",
  });
});
