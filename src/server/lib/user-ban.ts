import "server-only";
import { sql } from "drizzle-orm";
import { users } from "@/server/db/schema";

export const userIsNotBanned = sql<boolean>`not ${users.clerkBanned}
  and not ${users.clerkBanPending}
  and (${users.bannedUntil} is null or ${users.bannedUntil} <= clock_timestamp())`;
