import { describe, expect, it } from "vitest";
import {
  authorizedWorkerHealth,
  isWorkerName,
  workerDatabaseUrl,
  workerEnabled,
  workerFlags,
} from "@/server/modules/workers/config";
import { deliveryFailure } from "@/server/modules/workers/dispatch";
import { getWorkerHealth } from "@/server/modules/workers/health";
import { reminderStateError } from "@/server/modules/workers/reminders";
import { runWorker } from "@/server/modules/workers/runtime";

describe("test worker configuration", () => {
  it("defaults each worker off and keeps the flags independent", async () => {
    for (const name of Object.keys(workerFlags).filter(isWorkerName)) {
      expect(workerEnabled(name, { APP_ENV: "test" })).toBe(false);
      expect(
        workerEnabled(name, { APP_ENV: "test", [workerFlags[name]]: "true" }),
      ).toBe(true);
      await expect(runWorker(name, { APP_ENV: "test" })).resolves.toEqual({
        status: "disabled",
      });
    }
    expect(
      workerEnabled("inbound", {
        APP_ENV: "test",
        NEWAPP_WORKER_OUTBOUND: "true",
      }),
    ).toBe(false);
    expect(isWorkerName("constructor")).toBe(false);
  });

  it("refuses production, hosting, live dispatch and non-fixture database targets", () => {
    const env = {
      APP_ENV: "test",
      NEWAPP_WORKER_OUTBOUND: "true",
      NEWAPP_WORKER_DATABASE_URL:
        "postgresql://fixture:only-local@127.0.0.1:55432/cetld_workers_test",
    };
    expect(workerDatabaseUrl(env)).toBe(env.NEWAPP_WORKER_DATABASE_URL);
    for (const forbidden of [
      { APP_ENV: "production" },
      { APP_ENV: "preview" },
      { VERCEL: "1" },
      { VERCEL_ENV: "preview" },
      { DISPATCH_ENABLED: "true" },
      { MIGRATION_ALLOW_PRODUCTION: "yes" },
    ]) {
      expect(workerEnabled("outbound", { ...env, ...forbidden })).toBe(false);
      expect(() => workerDatabaseUrl({ ...env, ...forbidden })).toThrow(
        "Isolated worker database required",
      );
    }
    for (const url of [
      "postgresql://fixture:only-local@mbprssoufdelbszsawwu.supabase.co:5432/cetld_workers_test",
      env.NEWAPP_WORKER_DATABASE_URL.replace("127.0.0.1", "127.1"),
      env.NEWAPP_WORKER_DATABASE_URL.replace("cetld_workers_test", "postgres"),
      env.NEWAPP_WORKER_DATABASE_URL + "?host=example.invalid",
      env.NEWAPP_WORKER_DATABASE_URL.replace("55432", "99999"),
    ]) {
      expect(() =>
        workerDatabaseUrl({ ...env, NEWAPP_WORKER_DATABASE_URL: url }),
      ).toThrow("Isolated worker database required");
    }
  });

  it("requires an operator bearer for worker health and avoids touching a disabled database", async () => {
    const secret = "fixture-only-worker-health-token";
    const env = { APP_ENV: "test", NEWAPP_WORKER_HEALTH_SECRET: secret };
    const authorized = new Request("http://localhost", {
      headers: { authorization: `Bearer ${secret}` },
    });
    const bad = new Request("http://localhost", {
      headers: { authorization: `Bearer ${"z".repeat(secret.length)}` },
    });
    expect(authorizedWorkerHealth(bad, env)).toBe(false);
    expect(
      authorizedWorkerHealth(authorized, {
        NEWAPP_WORKER_HEALTH_SECRET: "short",
      }),
    ).toBe(false);
    expect((await getWorkerHealth(bad, "inbound", env)).status).toBe(404);
    expect((await getWorkerHealth(authorized, "unknown", env)).status).toBe(
      404,
    );
    const disabled = await getWorkerHealth(authorized, "inbound", env);
    expect(disabled.headers.get("cache-control")).toBe("no-store");
    expect(await disabled.json()).toEqual({ status: "disabled" });
  });
});

it("backs off only retryable delivery errors and caps attempts", () => {
  expect(deliveryFailure("FAKE_TEMPORARY", 1)).toEqual({
    state: "queued",
    retrySeconds: 30,
  });
  expect(deliveryFailure("FAKE_TEMPORARY", 4)).toEqual({
    state: "queued",
    retrySeconds: 240,
  });
  expect(deliveryFailure("FAKE_TEMPORARY", 5)).toEqual({
    state: "failed",
    retrySeconds: 0,
  });
  expect(deliveryFailure("FAKE_REJECTED", 1)).toEqual({
    state: "failed",
    retrySeconds: 0,
  });
});

it("requires current reminder eligibility and every snapshot comparison", () => {
  const current = {
    eligible: true,
    revisionMatches: true,
    epochMatches: true,
    scheduleMatches: true,
  };
  expect(reminderStateError(current)).toBeNull();
  expect(reminderStateError({ ...current, eligible: false })).toBe(
    "REMINDER_INELIGIBLE",
  );
  for (const key of [
    "revisionMatches",
    "epochMatches",
    "scheduleMatches",
  ] as const) {
    expect(reminderStateError({ ...current, [key]: false })).toBe(
      "REMINDER_STALE",
    );
  }
});
