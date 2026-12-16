import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { assistantInsights } from "@/server/db/schema";
import type { OwnerTx } from "@/server/modules/workspaces/owner.repository";
import type { AssistantInsightInput } from "@/shared/schemas/assistant-insights.schema";
const columns = {
  id: assistantInsights.id,
  prompt: assistantInsights.prompt,
  answer: assistantInsights.answer,
  createdAt: assistantInsights.createdAt,
};
export const assistantInsightRepository = {
  list(tx: OwnerTx, ownerId: string, workspaceId: string) {
    return tx
      .select(columns)
      .from(assistantInsights)
      .where(
        and(
          eq(assistantInsights.workspaceId, workspaceId),
          eq(assistantInsights.ownerId, ownerId),
        ),
      )
      .orderBy(desc(assistantInsights.createdAt), desc(assistantInsights.id))
      .limit(20);
  },
  async find(tx: OwnerTx, ownerId: string, input: AssistantInsightInput) {
    const [row] = await tx
      .select(columns)
      .from(assistantInsights)
      .where(
        and(
          eq(assistantInsights.workspaceId, input.workspaceId),
          eq(assistantInsights.ownerId, ownerId),
          eq(assistantInsights.requestId, input.requestId),
        ),
      );
    return row;
  },
  async add(
    tx: OwnerTx,
    ownerId: string,
    input: AssistantInsightInput,
    answer: string,
  ) {
    const [row] = await tx
      .insert(assistantInsights)
      .values({
        ...input,
        ownerId,
        answer,
      })
      .onConflictDoNothing({
        target: [assistantInsights.workspaceId, assistantInsights.requestId],
      })
      .returning(columns);
    return row;
  },
};
