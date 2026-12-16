"use client";

import Link from "next/link";
import {
  AssistantDraftComposer,
  AssistantDraftReview,
} from "./assistant-draft-review";
import { useEffect, useRef, useState } from "react";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { toUserMessage } from "@/client/lib/errors";
import {
  useAskAssistant,
  useAssistantHistory,
  useAssistantProposalAction,
  useAssistantProposals,
} from "@/client/queries/assistant.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import {
  assistantPrompts,
  type AssistantInsightInput,
} from "@/shared/schemas/assistant-insights.schema";

const suggestions = [
  {
    prompt: assistantPrompts.priorities,
    label: "Today’s priorities",
    key: "priorities",
  },
  { prompt: "Which invoices are most overdue?", label: "Overdue invoices" },
  { prompt: "Who owes us the most?", label: "Top balances" },
  {
    prompt: assistantPrompts.monthly_collections,
    label: "Monthly collections",
    key: "monthly_collections",
  },
  { prompt: "What should I follow up on next?", label: "Next follow-up" },
] as const;
const promptByText = new Map(
  Object.entries(assistantPrompts).map(([key, label]) => [
    label.toLowerCase().replace(/[.?]$/, ""),
    key as AssistantInsightInput["prompt"],
  ]),
);

export function AssistantInsightsPage({
  requestedWorkspace = "",
  modelDraftsAvailable,
}: {
  requestedWorkspace?: string;
  modelDraftsAvailable: boolean;
}) {
  const businesses = useWorkspaces();
  const [selected, select] = useState(requestedWorkspace);
  return (
    <QueryBoundary query={businesses}>
      {(rows) => {
        const owned = rows.filter((row) => row.canManageLifecycle);
        const business = selected
          ? owned.find((row) => row.id === selected)
          : owned[0];
        return (
          <>
            {owned.length > 1 && (
              <label className="field mb-4">
                Business
                <select
                  value={business?.id ?? ""}
                  onChange={(event) => select(event.target.value)}
                >
                  {!business && (
                    <option value="" disabled>
                      Choose a business
                    </option>
                  )}
                  {owned.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <AssistantThread
              key={business?.id ?? "unavailable"}
              workspaceId={business?.id ?? ""}
              modelDraftsAvailable={modelDraftsAvailable}
            />
          </>
        );
      }}
    </QueryBoundary>
  );
}

function AssistantThread({
  workspaceId,
  modelDraftsAvailable,
}: {
  workspaceId: string;
  modelDraftsAvailable: boolean;
}) {
  const history = useAssistantHistory(workspaceId);
  const proposals = useAssistantProposals(workspaceId);
  const thread = useRef<HTMLDivElement>(null);
  const latestSummary = history.data?.at(-1)?.id;
  const latestProposal = proposals.data?.[0]?.id;
  useEffect(() => {
    const viewport = thread.current;
    if (viewport && (latestSummary || latestProposal))
      viewport.scrollTop = viewport.scrollHeight;
  }, [latestSummary, latestProposal]);
  const ask = useAskAssistant();
  const plan = useAssistantProposalAction();
  const attempted = useRef<{ message: string; requestId: string } | null>(null);
  const [message, setMessage] = useState("");
  const planText = message.trim();
  const hasPendingDraft = proposals.data?.some(
    (item) => item.state === "pending",
  );
  const canPlan =
    modelDraftsAvailable && proposals.isSuccess && !hasPendingDraft;
  const busy = ask.isPending || plan.isPending;
  const typedPrompt = promptByText.get(
    message.trim().toLowerCase().replace(/[.?]$/, ""),
  );
  const run = (prompt: AssistantInsightInput["prompt"]) => {
    plan.reset();
    ask.mutate(
      { workspaceId, prompt, requestId: crypto.randomUUID() },
      {
        onSuccess: () => setMessage(""),
      },
    );
  };
  const planDraft = () => {
    ask.reset();
    if (attempted.current?.message !== planText) {
      attempted.current = { message: planText, requestId: crypto.randomUUID() };
    }
    plan.mutate(
      {
        action: "plan",
        workspaceId,
        requestId: attempted.current.requestId,
        message: planText,
      },
      {
        onSuccess: () => {
          attempted.current = null;
          setMessage("");
        },
      },
    );
  };
  return (
    <section className="assistant-shell" aria-labelledby="assistant-title">
      <header className="assistant-head">
        <div>
          <span className="assistant-kicker">Business assistant</span>
          <h2 id="assistant-title">Cetld Assistant</h2>
        </div>
        <div className="assistant-head-actions">
          <span className="assistant-presence">
            {workspaceId ? "Ledger summaries" : "Owner access required"}
          </span>
        </div>
      </header>
      <div
        className="assistant-thread"
        ref={thread}
        id="assistant-thread"
        role="log"
        aria-busy={busy}
      >
        {workspaceId ? (
          <QueryBoundary query={history}>
            {(entries) => (
              <QueryBoundary query={proposals}>
                {(reviews) => {
                  const items = [
                    ...entries.map((entry) => ({
                      kind: "summary" as const,
                      entry,
                    })),
                    ...reviews.map((entry) => ({
                      kind: "review" as const,
                      entry,
                    })),
                  ].sort(
                    (a, b) =>
                      a.entry.createdAt.localeCompare(b.entry.createdAt) ||
                      a.entry.id.localeCompare(b.entry.id),
                  );
                  return items.length ? (
                    items.map(({ kind, entry }) =>
                      kind === "review" ? (
                        <AssistantDraftReview
                          key={entry.id}
                          workspaceId={workspaceId}
                          proposal={entry}
                        />
                      ) : (
                        <div key={entry.id}>
                          <article className="assistant-message user">
                            <div className="assistant-message-label">You</div>
                            <div className="assistant-bubble">
                              {assistantPrompts[entry.prompt]}
                            </div>
                          </article>
                          <article className="assistant-message assistant">
                            <div className="assistant-message-label">Cetld</div>
                            <div className="assistant-bubble">
                              {entry.answer.split("\n").map((line, index) => (
                                <p key={index}>{line}</p>
                              ))}
                            </div>
                          </article>
                        </div>
                      ),
                    )
                  ) : (
                    <div className="assistant-empty">
                      <span className="assistant-mark">
                        <LegacyIcon name="assistant" />
                      </span>
                      <h1>What needs attention?</h1>
                      <p>
                        Answers from your invoices, payments &amp; customers.
                      </p>
                      <div className="assistant-suggestions">
                        {suggestions.map((item) => (
                          <button
                            type="button"
                            key={item.prompt}
                            aria-label={item.prompt}
                            disabled={!("key" in item) || busy}
                            onClick={() => {
                              if ("key" in item) run(item.key);
                            }}
                          >
                            <span>{item.label}</span>
                            <LegacyIcon name="arrow" />
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }}
              </QueryBoundary>
            )}
          </QueryBoundary>
        ) : (
          <p className="assistant-empty">
            Choose a business you own to access Assistant history.
          </p>
        )}
      </div>
      <div className="assistant-compose-wrap">
        {workspaceId && proposals.data && (
          <AssistantDraftComposer
            workspaceId={workspaceId}
            pending={Boolean(hasPendingDraft) || plan.isPending}
          />
        )}
        {ask.isError && (
          <div className="assistant-error" role="alert">
            {toUserMessage(ask.error)}
          </div>
        )}
        {plan.isError && (
          <div className="assistant-error" role="alert">
            {toUserMessage(plan.error)}
          </div>
        )}
        <form
          className="assistant-composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (!workspaceId || busy) return;
            if (typedPrompt) run(typedPrompt);
            else if (canPlan && planText) planDraft();
          }}
        >
          <Link
            href={{
              pathname: "/invoices",
              query: workspaceId ? { workspaceId } : undefined,
              hash: "new-invoice",
            }}
            className="assistant-attach"
            aria-label="Review an invoice photo"
            title="Review an invoice photo"
          >
            <LegacyIcon name="invoice" />
          </Link>
          <label className="sr-only" htmlFor="assistant-input">
            Ask Cetld Assistant
          </label>
          <textarea
            id="assistant-input"
            name="message"
            rows={1}
            maxLength={modelDraftsAvailable ? 1000 : 100}
            placeholder={
              modelDraftsAvailable
                ? "Prepare an invoice draft for INR 500.00…"
                : "Ask Cetld…"
            }
            value={message}
            disabled={!workspaceId || busy}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <button
            type="submit"
            className="assistant-send"
            aria-label="Send message"
            disabled={
              !workspaceId || busy || (!typedPrompt && !(canPlan && planText))
            }
          >
            <LegacyIcon name="arrow" />
          </button>
        </form>
        <div className="assistant-compose-note">
          {modelDraftsAvailable
            ? "Draft requests are sent to OpenRouter. Review and confirm the draft before it is saved."
            : "Ledger summaries and manual draft review are available."}
        </div>
      </div>
    </section>
  );
}
