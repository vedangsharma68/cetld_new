import "server-only";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces";
import { invoices } from "./invoices";
import type { AssistantDraft } from "@/shared/schemas/assistant-proposals.schema";

export const assistantDraftProposals = pgTable(
  "assistant_draft_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: uuid("owner_id").notNull(),
    requestId: uuid("request_id").notNull(),
    inputDigest: text("input_digest").notNull(),
    draft: jsonb("draft").$type<AssistantDraft>().notNull(),
    source: text("source", { enum: ["form", "model"] }).notNull(),
    state: text("state", {
      enum: ["pending", "confirmed", "cancelled", "expired"],
    })
      .notNull()
      .default("pending"),
    invoiceId: uuid("invoice_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.workspaceId, t.ownerId],
      foreignColumns: [workspaces.id, workspaces.ownerId],
      name: "assistant_draft_proposals_workspace_owner_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.workspaceId, t.invoiceId],
      foreignColumns: [invoices.workspaceId, invoices.id],
      name: "assistant_draft_proposals_workspace_invoice_fk",
    }),
    unique("assistant_draft_proposal_request_key").on(
      t.workspaceId,
      t.requestId,
    ),
    uniqueIndex("assistant_draft_pending_per_workspace")
      .on(t.workspaceId)
      .where(sql`${t.state} = 'pending'`),
    index("assistant_draft_history_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check(
      "assistant_draft_state_check",
      sql`${t.state} in ('pending', 'confirmed', 'cancelled', 'expired')`,
    ),
    check(
      "assistant_draft_source_check",
      sql`${t.source} in ('form', 'model')`,
    ),
    check(
      "assistant_draft_invoice_state_check",
      sql`(${t.state} = 'confirmed') = (${t.invoiceId} is not null)`,
    ),
  ],
).enableRLS();
