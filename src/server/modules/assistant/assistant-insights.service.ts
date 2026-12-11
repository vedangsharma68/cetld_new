import "server-only";
import { ConflictError, NotFoundError } from "@/server/lib/errors";
import { readInvoiceOverview } from "@/server/modules/invoices/invoice-overview.repository";
import { withWorkspaceOwner } from "@/server/modules/workspaces/owner.repository";
import type { AssistantInsightInput } from "@/shared/schemas/assistant-insights.schema";
import type { InvoiceOverview } from "@/shared/schemas/invoice-overview.schema";
import { assistantInsightRepository } from "./assistant-insights.repository";

function answerFromLedger(
  prompt: AssistantInsightInput["prompt"],
  overview: InvoiceOverview,
) {
  const heading =
    prompt === "priorities"
      ? "Your collections priorities"
      : "Recorded collections this month";
  const rows = overview.currencies
    .slice(0, 20)
    .map((row) =>
      prompt === "priorities"
        ? `${row.currency}: ${row.overdueCount} overdue invoice(s) totaling ${row.overdue}. Due in the next 7 days: ${row.dueSoon}.`
        : `${row.currency} ${row.collectedThisMonth}`,
    );
  if (overview.currencies.length > rows.length)
    rows.push("More currencies are available in Collections Pulse.");
  return [heading, ...rows, `Business timezone: ${overview.timezone}.`].join(
    "\n",
  );
}

export const assistantInsightService = {
  list(userId: string, workspaceId: string) {
    return withWorkspaceOwner(
      userId,
      workspaceId,
      "Assistant history",
      async (tx) =>
        (
          await assistantInsightRepository.list(tx, userId, workspaceId)
        ).reverse(),
    );
  },
  ask(userId: string, input: AssistantInsightInput) {
    return withWorkspaceOwner(
      userId,
      input.workspaceId,
      "Assistant history",
      async (tx) => {
        let row = await assistantInsightRepository.find(tx, userId, input);
        if (!row) {
          const overview = await readInvoiceOverview(
            userId,
            input.workspaceId,
            tx,
          );
          if (!overview) throw new NotFoundError("Assistant history");
          const answer = answerFromLedger(input.prompt, overview);
          row =
            (await assistantInsightRepository.add(tx, userId, input, answer)) ??
            (await assistantInsightRepository.find(tx, userId, input));
        }
        if (!row || row.prompt !== input.prompt)
          throw new ConflictError(
            "ASSISTANT_REQUEST_MISMATCH",
            "Use a new request for a different question.",
          );
        return row;
      },
    );
  },
};
