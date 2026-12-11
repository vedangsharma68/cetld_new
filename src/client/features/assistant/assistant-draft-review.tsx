"use client";

import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "@/client/queries/query-keys";
import { useEffect, useRef, useState } from "react";
import { useAssistantProposalAction } from "@/client/queries/assistant.queries";
import { toUserMessage } from "@/client/lib/errors";
import { legacyMoney } from "@/client/features/legacy-ui/legacy-money";
import {
  assistantDraftFields,
  type AssistantProposal,
} from "@/shared/schemas/assistant-proposals.schema";
import { createInvoiceSchema } from "@/shared/schemas/invoices.schema";

export function AssistantDraftComposer({
  workspaceId,
  pending,
}: {
  workspaceId: string;
  pending: boolean;
}) {
  const mutation = useAssistantProposalAction();
  const attempted = useRef<{ fields: string; requestId: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return open && !pending ? (
    <form
      className="assistant-confirm-card settings-fields"
      aria-label="Prepare a draft invoice"
      onSubmit={(event) => {
        event.preventDefault();
        setError("");
        const values = new FormData(event.currentTarget);
        const result = assistantDraftFields.safeParse({
          invoiceNumber: values.get("invoiceNumber"),
          amount: values.get("amount"),
          currency: values.get("currency"),
          dueDate: values.get("dueDate") || null,
        });
        if (!result.success) {
          setError(
            result.error.issues[0]?.message ?? "Review the draft fields.",
          );
          return;
        }
        const fields = JSON.stringify(result.data);
        if (attempted.current?.fields !== fields) {
          attempted.current = { fields, requestId: crypto.randomUUID() };
        }
        mutation.mutate(
          {
            action: "prepare",
            workspaceId,
            requestId: attempted.current.requestId,
            draft: result.data,
          },
          {
            onSuccess: () => {
              attempted.current = null;
              setOpen(false);
            },
          },
        );
      }}
    >
      <h3>Prepare a draft invoice</h3>
      <p>
        Enter the details for review. The proposal saves an unlinked draft only
        after you confirm.
      </p>
      <label className="field">
        Invoice number
        <input
          name="invoiceNumber"
          maxLength={100}
          placeholder="Assign on confirmation"
        />
      </label>
      <label className="field">
        Amount
        <input name="amount" inputMode="decimal" required />
      </label>
      <label className="field">
        Currency
        <select name="currency" defaultValue="INR">
          {createInvoiceSchema.shape.currency.options.map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
      </label>
      <label className="field">
        Due date
        <input type="date" name="dueDate" />
      </label>
      {(error || mutation.isError) && (
        <p role="alert">{error || toUserMessage(mutation.error)}</p>
      )}
      <div className="assistant-confirm-actions">
        <button
          className="btn primary small"
          type="submit"
          disabled={mutation.isPending}
        >
          Review draft
        </button>
        <button
          className="btn small"
          type="button"
          disabled={mutation.isPending}
          onClick={() => setOpen(false)}
        >
          Close
        </button>
      </div>
    </form>
  ) : (
    <button
      className="btn small"
      type="button"
      disabled={pending}
      onClick={() => {
        setError("");
        mutation.reset();
        setOpen(true);
      }}
    >
      Prepare invoice draft
    </button>
  );
}

export function AssistantDraftReview({
  workspaceId,
  proposal,
}: {
  workspaceId: string;
  proposal: AssistantProposal;
}) {
  const mutation = useAssistantProposalAction();
  const [expired, setExpired] = useState(false);
  const cache = useQueryClient();
  useEffect(() => {
    if (proposal.state !== "pending") return;
    const timer = window.setTimeout(
      () => {
        setExpired(true);
        void cache.invalidateQueries({
          queryKey: qk.assistantProposals(workspaceId),
        });
      },
      Math.max(0, Date.parse(proposal.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [proposal.expiresAt, proposal.state, cache, workspaceId]);
  const state =
    proposal.state === "pending" && expired ? "expired" : proposal.state;
  return (
    <div>
      <article className="assistant-message user">
        <div className="assistant-message-label">You</div>
        <div className="assistant-bubble">Prepare an invoice draft</div>
      </article>
      <article className="assistant-message assistant">
        <div className="assistant-message-label">Cetld</div>
        <div className="assistant-bubble">
          <section
            className="assistant-confirm-card"
            aria-label="Business action confirmation"
          >
            <h3>New invoice</h3>
            <dl>
              <div>
                <dt>Invoice</dt>
                <dd>
                  {proposal.draft.invoiceNumber || "Assigned on confirmation"}
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>
                  {legacyMoney(proposal.draft.amount, proposal.draft.currency)}
                </dd>
              </div>
              <div>
                <dt>Due date</dt>
                <dd>{proposal.draft.dueDate || "Not provided"}</dd>
              </div>
            </dl>
            {state === "pending" ? (
              <div className="assistant-confirm-actions">
                <button
                  type="button"
                  className="btn primary small"
                  disabled={mutation.isPending}
                  onClick={() =>
                    mutation.mutate({
                      action: "confirm",
                      workspaceId,
                      proposalId: proposal.id,
                      confirmed: true,
                    })
                  }
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={mutation.isPending}
                  onClick={() =>
                    mutation.mutate({
                      action: "cancel",
                      workspaceId,
                      proposalId: proposal.id,
                    })
                  }
                >
                  Cancel
                </button>
              </div>
            ) : (
              <p>
                {state === "confirmed" && proposal.invoiceId ? (
                  <Link href={`/invoices/${proposal.invoiceId}`}>
                    Confirmed · View draft invoice
                  </Link>
                ) : state === "cancelled" ? (
                  "Canceled. No invoice was created."
                ) : (
                  "Proposal expired. Prepare a new draft."
                )}
              </p>
            )}
            {mutation.isError && (
              <p role="alert">{toUserMessage(mutation.error)}</p>
            )}
          </section>
        </div>
      </article>
    </div>
  );
}
