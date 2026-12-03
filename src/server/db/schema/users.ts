import "server-only";
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  check,
} from "drizzle-orm/pg-core";
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    name: text("name"),
    clerkUserId: text("clerk_user_id").unique(),
    clerkBanned: boolean("clerk_banned").notNull().default(false),
    clerkBanPending: boolean("clerk_ban_pending").notNull().default(false),
    clerkWebhookBanPending: boolean("clerk_webhook_ban_pending")
      .notNull()
      .default(false),
    role: text("role", { enum: ["admin", "member", "viewer"] })
      .notNull()
      .default("viewer"),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    bannedUntil: timestamp("banned_until", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "users_role_check",
      sql`${table.role} in ('admin','member','viewer')`,
    ),
  ],
).enableRLS();
