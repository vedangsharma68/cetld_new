import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { workerDatabaseUrl, type WorkerEnv } from "./config";

export function openWorkerDatabase(env: WorkerEnv) {
  const client = postgres(workerDatabaseUrl(env), {
    ssl: false,
    max: 4,
    prepare: false,
    connect_timeout: 3,
    connection: { statement_timeout: 3000, lock_timeout: 2000 },
  });
  return { db: drizzle(client), close: () => client.end({ timeout: 3 }) };
}

export type WorkerDb = ReturnType<typeof openWorkerDatabase>["db"];
export type WorkerTx = Parameters<Parameters<WorkerDb["transaction"]>[0]>[0];
