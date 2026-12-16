import "server-only";
import { createHash } from "node:crypto";
import type { assistantDraftProposals } from "@/server/db/schema";
import { AppError, ConflictError, NotFoundError } from "@/server/lib/errors";
import { createInvoiceInTransaction } from "@/server/modules/invoices/invoices.repository";
import { withWorkspaceOwner } from "@/server/modules/workspaces/owner.repository";
import {
  assistantDraftFields,
  type AssistantDraft,
  type AssistantProposal,
  type AssistantProposalInput,
} from "@/shared/schemas/assistant-proposals.schema";
import { assistantProposalRepository as store } from "./assistant-proposals.repository";
import { configuredDraftPlanner } from "./nemotron-draft-planner";

type Planner = (message: string) => Promise<AssistantDraft>;
type Row = typeof assistantDraftProposals.$inferSelect;
function view(row: Row, now: Date): AssistantProposal {
  return {
    id: row.id,
    draft: assistantDraftFields.parse(row.draft),
    source: row.source,
    state:
      row.state === "pending" && row.expiresAt <= now ? "expired" : row.state,
    invoiceId: row.invoiceId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export function createAssistantProposalService(planner?: Planner) {
  const authorized = <T>(
    userId: string,
    workspaceId: string,
    run: Parameters<typeof withWorkspaceOwner<T>>[3],
  ) => withWorkspaceOwner(userId, workspaceId, "Assistant proposal", run);

  return {
    list(userId: string, workspaceId: string) {
      return authorized(userId, workspaceId, async (tx) => {
        const now = await store.clock(tx);
        return (await store.list(tx, userId, workspaceId)).map((row) =>
          view(row, now),
        );
      });
    },
    async act(
      userId: string,
      input: AssistantProposalInput,
    ): Promise<AssistantProposal> {
      const { workspaceId, action } = input;
      if (action === "confirm" || action === "cancel") {
        return authorized(userId, workspaceId, async (tx) => {
          const row = await store.byId(
            tx,
            userId,
            workspaceId,
            input.proposalId,
          );
          if (!row) throw new NotFoundError("Assistant proposal");
          const now = await store.clock(tx);
          const current = view(row, now);
          if (
            current.state === (action === "confirm" ? "confirmed" : "cancelled")
          )
            return current;
          if (current.state !== "pending")
            throw new ConflictError(
              "PROPOSAL_CLOSED",
              "This proposal is already closed.",
            );
          if (action === "cancel")
            return view(await store.resolve(tx, row, null), now);
          const invoice = await createInvoiceInTransaction(tx, userId, {
            workspaceId,
            ...current.draft,
          });
          if (!invoice) throw new NotFoundError("Invoice customer");
          if (
            current.draft.invoiceNumber &&
            invoice.invoiceNumber !== current.draft.invoiceNumber
          )
            throw new ConflictError(
              "PROPOSAL_NUMBER_CHANGED",
              "That invoice number is unavailable. Cancel and prepare a new draft.",
            );
          return view(await store.resolve(tx, row, invoice.id), now);
        });
      }

      const digest = createHash("sha256")
        .update(
          JSON.stringify(
            action === "plan" ? [action, input.message] : [action, input.draft],
          ),
        )
        .digest("hex");
      const replay = (row: Row, now: Date) => {
        if (row.inputDigest !== digest)
          throw new ConflictError(
            "PROPOSAL_REQUEST_MISMATCH",
            "Use a new request to prepare different details.",
          );
        return view(row, now);
      };

      // Model work must run outside the transaction. Recheck the owner and
      // request identity inside the write transaction before storing output.
      let draft: AssistantDraft;
      if (action === "plan") {
        const existing = await authorized(userId, workspaceId, async (tx) => {
          const row = await store.byRequest(
            tx,
            userId,
            workspaceId,
            input.requestId,
          );
          return row ? replay(row, await store.clock(tx)) : null;
        });
        if (existing) return existing;
        if (!planner)
          throw new AppError(
            503,
            "ASSISTANT_MODEL_UNAVAILABLE",
            "Free-form draft planning is unavailable. You can prepare the draft from its fields.",
          );
        draft = assistantDraftFields.parse(await planner(input.message));
      } else {
        draft = input.draft;
      }
      return authorized(userId, workspaceId, async (tx) => {
        await store.lockWorkspace(tx, workspaceId);
        const now = await store.clock(tx);
        const existing = await store.byRequest(
          tx,
          userId,
          workspaceId,
          input.requestId,
        );
        if (existing) return replay(existing, now);
        if (await store.pending(tx, userId, workspaceId, now))
          throw new ConflictError(
            "PROPOSAL_PENDING",
            "Confirm or cancel the current draft before preparing another.",
          );
        return view(
          await store.prepare(tx, {
            workspaceId,
            ownerId: userId,
            requestId: input.requestId,
            inputDigest: digest,
            draft,
            source: action === "plan" ? "model" : "form",
            expiresAt: new Date(now.valueOf() + 10 * 60_000),
          }),
          now,
        );
      });
    },
  };
}

export const assistantProposalService = createAssistantProposalService(
  configuredDraftPlanner,
);
