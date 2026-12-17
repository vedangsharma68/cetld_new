import "server-only";
import { z } from "zod";

export type NemotronPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type NemotronMessage = {
  role: "system" | "user";
  content: string | NemotronPart[];
};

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

export function createNemotronCompletion(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
) {
  return async ({
    messages,
    maxTokens,
    temperature,
    signal,
  }: {
    messages: NemotronMessage[];
    maxTokens: number;
    temperature: number;
    signal?: AbortSignal;
  }) => {
    const timeout = AbortSignal.timeout(16_000);
    const response = await fetchImpl(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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
    if (!response.ok) throw new Error("OpenRouter rejected the request");
    const {
      choices: [choice],
    } = completion.parse(await response.json());
    return {
      content: choice.message.content,
      finishReason: choice.finish_reason,
    };
  };
}

export const nemotronApiKey = process.env.ASSISTANT_OPENROUTER_API_KEY?.trim();
