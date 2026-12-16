import "server-only";
import { z } from "zod";
import { createAssistantDraftPlanner } from "./assistant-draft-planner";

const model = "nvidia/nemotron-3.5-super-vl:free";
const completion = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        content: z.string().min(1).max(2000),
        tool_calls: z.array(z.unknown()).max(0).optional(),
      }),
    }),
  ]),
});

export function createNemotronDraftPlanner(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
) {
  return createAssistantDraftPlanner({
    async generate({ messages, maxTokens, temperature }) {
      const response = await fetchImpl(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(16_000),
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature,
            reasoning: { enabled: false },
            response_format: { type: "json_object" },
            provider: {
              only: ["nvidia"],
              allow_fallbacks: false,
              data_collection: "deny",
              zdr: true,
              require_parameters: true,
            },
          }),
        },
      );
      if (!response.ok)
        throw new Error("OpenRouter rejected the draft request");
      const {
        choices: [choice],
      } = completion.parse(await response.json());
      return {
        content: choice.message.content,
        finishReason: choice.finish_reason,
      };
    },
  });
}

const apiKey = process.env.ASSISTANT_OPENROUTER_API_KEY?.trim();
export const configuredDraftPlanner = apiKey
  ? createNemotronDraftPlanner(apiKey)
  : undefined;
