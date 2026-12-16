import "server-only";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  primaryKey,
  boolean,
  bigint,
  integer,
  index,
} from "drizzle-orm/pg-core";
import { users } from "./users";
import { workspaces } from "./workspaces";
export const providerAccounts = pgTable(
  "provider_accounts",
  {
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.providerAccountId] }),
  ],
).enableRLS();
export const signupInvites = pgTable("signup_invites_v2", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, {
    onDelete: "cascade",
  }),
  consumedBy: uuid("consumed_by").references(() => users.id),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}).enableRLS();
export const clerkIdentitySync = pgTable("clerk_identity_sync", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
  deleted: boolean("deleted").notNull().default(false),
}).enableRLS();
export const clerkWebhookReceipts = pgTable("clerk_webhook_receipts", {
  id: text("id").primaryKey(),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  },
  (table) => [index("auth_rate_limits_window_idx").on(table.windowStart)],
).enableRLS();
