import "server-only";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { getEnv } from "@/env";
import { loopbackPostgres } from "@/shared/config/hosted-target";
import { supabasePostgresTls } from "@/shared/config/supabase-postgres-tls";
import * as schema from "./schema";
const globalForDb = globalThis as unknown as {
  cetldSql?: ReturnType<typeof postgres>;
};
export const sql =
  globalForDb.cetldSql ??
  postgres(getEnv().DATABASE_URL, {
    prepare: false,
    ssl: loopbackPostgres(getEnv().DATABASE_URL, "6543")
      ? false
      : supabasePostgresTls,
    max: 5,
    connect_timeout: 5,
    idle_timeout: 20,
  });
globalForDb.cetldSql = sql;
export const db = drizzle(sql, { schema });
