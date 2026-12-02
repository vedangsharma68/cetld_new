import "server-only";
import { timingSafeEqual } from "node:crypto";

export const workerFlags = {
  outbound: "NEWAPP_WORKER_OUTBOUND",
  inbound: "NEWAPP_WORKER_INBOUND",
  reminders: "NEWAPP_WORKER_REMINDERS",
  scheduler: "NEWAPP_WORKER_SCHEDULER",
  expiry: "NEWAPP_WORKER_EXPIRY",
  retention: "NEWAPP_WORKER_RETENTION",
} as const;
export type WorkerName = keyof typeof workerFlags;
export type WorkerEnv = Readonly<Record<string, string | undefined>>;

export function isWorkerName(value: string): value is WorkerName {
  return Object.hasOwn(workerFlags, value);
}

function isLocalTestEnvironment(env: WorkerEnv) {
  return (
    env.APP_ENV === "test" &&
    !env.VERCEL &&
    !env.VERCEL_ENV &&
    env.MIGRATION_ALLOW_PRODUCTION !== "yes" &&
    (env.DISPATCH_ENABLED === undefined || env.DISPATCH_ENABLED === "false")
  );
}

export function workerEnabled(name: WorkerName, env: WorkerEnv) {
  return isLocalTestEnvironment(env) && env[workerFlags[name]] === "true";
}

export function fixtureInvoiceSaveEnabled(env: WorkerEnv) {
  return (
    workerEnabled("inbound", env) && env.NEWAPP_WORKER_INVOICE_SAVE === "true"
  );
}

export function workerDatabaseUrl(env: WorkerEnv): string {
  // Require a literal loopback DSN. Reject DSN options, Unix sockets, URLs
  // that normalize to loopback, and the main app's database configuration.
  const value = env.NEWAPP_WORKER_DATABASE_URL ?? "";
  if (
    !isLocalTestEnvironment(env) ||
    !/^postgresql:\/\/[a-zA-Z0-9_]+:[a-zA-Z0-9_-]+@127\.0\.0\.1:[1-9][0-9]{0,4}\/cetld_workers_test$/.test(
      value,
    ) ||
    !value.endsWith("/cetld_workers_test") ||
    !URL.canParse(value) ||
    /mbprssoufdelbszsawwu/i.test(value)
  ) {
    throw new Error("Isolated worker database required");
  }
  return value;
}

export function authorizedWorkerHealth(request: Request, env: WorkerEnv) {
  const secret = env.NEWAPP_WORKER_HEALTH_SECRET;
  if (!secret || secret.length < 32) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const presented = Buffer.from(request.headers.get("authorization") ?? "");
  return (
    expected.length === presented.length && timingSafeEqual(expected, presented)
  );
}
