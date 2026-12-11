"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toUserMessage } from "@/client/lib/errors";
import { useAskAssistant } from "@/client/queries/assistant.queries";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";

export function OverviewAssistant({
  workspaceId,
  canUseAssistant,
}: {
  workspaceId: string;
  canUseAssistant: boolean;
}) {
  const router = useRouter();
  const ask = useAskAssistant();
  return (
    <section
      className="overview-assistant panel"
      aria-labelledby="overview-assistant-title"
    >
      <div className="overview-assistant-copy">
        <span className="assistant-kicker">Business assistant</span>
        <h2 id="overview-assistant-title">Your next move, made clear.</h2>
        <p>Ask about invoices, payments &amp; customers.</p>
        <div className="overview-assistant-actions">
          <button
            type="button"
            className="assistant-suggestion"
            aria-label="What needs my attention today?"
            disabled={!canUseAssistant || ask.isPending}
            onClick={() =>
              ask.mutate(
                {
                  workspaceId,
                  prompt: "priorities",
                  requestId: crypto.randomUUID(),
                },
                {
                  onSuccess: () =>
                    router.push(
                      `/assistant?${new URLSearchParams({ workspaceId })}`,
                    ),
                },
              )
            }
          >
            Today’s priorities
          </button>
          <button
            type="button"
            className="assistant-suggestion"
            aria-label="Which invoices are most overdue?"
            disabled
          >
            Overdue invoices
          </button>
          <Link
            href={{ pathname: "/assistant", query: { workspaceId } }}
            className="btn primary small"
          >
            Open Assistant <LegacyIcon name="arrow" />
          </Link>
        </div>
        {ask.isError && <p role="alert">{toUserMessage(ask.error)}</p>}
      </div>
      <span className="assistant-mark" aria-hidden="true">
        <LegacyIcon name="assistant" />
      </span>
    </section>
  );
}
