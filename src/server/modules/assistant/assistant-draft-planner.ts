import "server-only";
import { z } from "zod";
import { AppError } from "@/server/lib/errors";
import { assistantDraftFields } from "@/shared/schemas/assistant-proposals.schema";

type DraftProvider = {
  generate(input: {
    messages: Array<{ role: "system" | "user"; content: string }>;
    maxTokens: number;
    temperature: number;
  }): Promise<{
    content?: string;
    toolCalls?: unknown[];
    finishReason?: string;
  }>;
};

const planSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("draft_invoice"), draft: assistantDraftFields })
    .strict(),
  z.object({ action: z.literal("unsupported") }).strict(),
]);

function containsField(message: string, value: string) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w.-])`).test(message);
}

// The app has no configured planner. This adapter requires an explicitly
// supplied, approved private-input transport and is exercised with synthetic
// inputs in tests. It has no access to ledger, history, recipients or tools.
export function createAssistantDraftPlanner(provider: DraftProvider) {
  return async (message: string) => {
    const fail = () =>
      new AppError(
        422,
        "ASSISTANT_DRAFT_UNAVAILABLE",
        "The request did not contain a supported invoice draft with exact details.",
      );
    if (!message.trim() || message.length > 1000) throw fail();
    const result = await provider
      .generate({
        messages: [
          {
            role: "system",
            content:
              "Return a single JSON object. Only an explicit request to prepare an unlinked invoice draft is supported. Return {action:'draft_invoice',draft:{amount,currency,invoiceNumber,dueDate}} with the amount as exact decimal text, the exact currency code, an explicitly supplied invoice number or an empty string, and an explicitly supplied ISO due date or null. Never issue, send, delete, pay, modify, look up a record, or invent a field. Otherwise return {action:'unsupported'}. Use valid JSON with double quotes.",
          },
          { role: "user", content: message },
        ],
        maxTokens: 220,
        temperature: 0,
      })
      .catch(() => {
        throw new AppError(
          503,
          "ASSISTANT_MODEL_ERROR",
          "Free-form draft planning is temporarily unavailable.",
        );
      });
    if (
      !result.content ||
      result.content.length > 2000 ||
      result.toolCalls?.length ||
      /length|max_tokens|content_filter/i.test(result.finishReason ?? "")
    )
      throw fail();
    let raw: unknown;
    try {
      raw = JSON.parse(result.content);
    } catch {
      throw fail();
    }
    const plan = planSchema.safeParse(raw);
    if (!plan.success || plan.data.action !== "draft_invoice") throw fail();
    const { draft } = plan.data;
    const facts = [
      draft.amount,
      draft.currency,
      draft.invoiceNumber,
      draft.dueDate,
    ].filter((value): value is string => Boolean(value));
    if (!facts.every((value) => containsField(message, value))) throw fail();
    return draft;
  };
}
