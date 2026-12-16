import "server-only";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces";

export const assistantInsights = pgTable(
  "assistant_insights",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: uuid("owner_id").notNull(),
    requestId: uuid("request_id").notNull(),
    prompt: text("prompt", {
      enum: ["priorities", "monthly_collections"],
    }).notNull(),
    answer: text("answer").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.workspaceId, t.ownerId],
      foreignColumns: [workspaces.id, workspaces.ownerId],
    }).onDelete("cascade"),
    unique("assistant_insight_request_key").on(t.workspaceId, t.requestId),
    index("assistant_insight_history_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check(
      "assistant_insight_prompt_check",
      sql`${t.prompt} in ('priorities', 'monthly_collections')`,
    ),
    check(
      "assistant_insight_answer_length_check",
      sql`length(${t.answer}) between 1 and 4000`,
    ),
  ],
).enableRLS();
