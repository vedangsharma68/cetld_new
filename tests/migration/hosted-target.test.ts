import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  candidateConnectionsValid,
  hostedSupabaseProject,
  hostedWebTarget,
  nextVercelTarget,
} from "@/shared/config/hosted-target";

const project = "synthetichosted12345";
const candidate = {
  APP_ENV: "preview",
  DISPATCH_ENABLED: "false",
  NEXT_SUPABASE_PROJECT_REF: project,
  SUPABASE_URL: `https://${project}.supabase.co`,
  DATABASE_URL: `postgresql://postgres.${project}:fixture@aws-0-synthetic.pooler.supabase.com:6543/postgres`,
  DIRECT_URL: `postgresql://postgres:fixture@db.${project}.supabase.co:5432/postgres`,
};

describe("candidate project identity", () => {
  it("pins both Postgres endpoints and the Storage project", () => {
    expect(hostedSupabaseProject(candidate)).toBe(project);
    expect(
      hostedSupabaseProject({
        ...candidate,
        DIRECT_URL: candidate.DATABASE_URL.replace(":6543/", ":5432/"),
      }),
    ).toBe(project);
    for (const settings of [
      {},
      { ...candidate, DIRECT_URL: candidate.DATABASE_URL },
      { ...candidate, SUPABASE_URL: `https://${project}.supabase.co.invalid` },
      { ...candidate, DIRECT_URL: candidate.DIRECT_URL + "?sslmode=disable" },
      {
        ...candidate,
        DATABASE_URL: candidate.DATABASE_URL + "?host=127.0.0.1",
      },
      Object.fromEntries(
        Object.entries(candidate).map(([key, value]) => [
          key,
          value.replaceAll(project, "mbprssoufdelbszsawwu"),
        ]),
      ),
    ])
      expect(hostedSupabaseProject(settings)).toBeNull();
  });

  it("pins non-loopback connections in every application mode", () => {
    const local = {
      DATABASE_URL: "postgresql://fixture@127.0.0.1:6543/postgres",
      DIRECT_URL: "postgresql://fixture@127.0.0.1:5432/postgres",
      SUPABASE_URL: "http://127.0.0.1:54321",
    };
    expect(candidateConnectionsValid(local)).toBe(true);
    expect(candidateConnectionsValid({ ...local, APP_ENV: "production" })).toBe(
      false,
    );
    for (const APP_ENV of ["development", "test", "preview", "production"]) {
      expect(candidateConnectionsValid({ ...candidate, APP_ENV })).toBe(true);
      expect(
        candidateConnectionsValid({
          ...candidate,
          APP_ENV,
          NEXT_SUPABASE_PROJECT_REF: "",
        }),
      ).toBe(false);
      expect(
        candidateConnectionsValid({
          ...local,
          APP_ENV,
          SUPABASE_URL: candidate.SUPABASE_URL,
        }),
      ).toBe(false);
      expect(
        candidateConnectionsValid({
          ...local,
          APP_ENV,
          DATABASE_URL: candidate.DATABASE_URL,
        }),
      ).toBe(false);
      expect(
        candidateConnectionsValid({
          ...local,
          APP_ENV,
          DIRECT_URL: candidate.DIRECT_URL,
        }),
      ).toBe(false);
    }
  });

  it("rejects other Vercel projects even with valid candidate database configuration", () => {
    const vercel = {
      ...candidate,
      VERCEL: "1",
      VERCEL_PROJECT_NAME: "cetld-next",
      NEXT_VERCEL_PROJECT_ID: "prj_nextSynthetic",
      VERCEL_PROJECT_ID: "prj_nextSynthetic",
    };
    expect(nextVercelTarget(vercel)).toBe(true);
    expect(
      nextVercelTarget({ ...vercel, VERCEL_PROJECT_ID: "prj_legacySynthetic" }),
    ).toBe(false);
    expect(nextVercelTarget({ ...vercel, VERCEL_PROJECT_NAME: "legacy" })).toBe(
      false,
    );
    expect(nextVercelTarget({ ...vercel, DISPATCH_ENABLED: "true" })).toBe(
      false,
    );
  });

  it("checks a pinned target without connecting and rejects an unapproved apply", () => {
    const check = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ["--import", "tsx", "scripts/migration/migrate.ts", ...args],
        {
          env: {
            ...candidate,
            NODE_ENV: "test",
            APP_ENV: "production",
            MIGRATION_ALLOW_PRODUCTION: "no",
          },
          encoding: "utf8",
          timeout: 4000,
        },
      );
    const good = check("--check", "--project-ref", project);
    expect(good.status).toBe(0);
    expect(good.stdout).toContain("matches the pinned Supabase project");
    expect(
      check("--check", "--project-ref", "abcdefghijklmnopqrstuvwxyz").status,
    ).toBe(1);
    expect(check("--apply", "--project-ref", project).stderr).toContain(
      "locked pending cutover approval",
    );
  });
});

describe("public web release target", () => {
  it("admits only the configured new project without enabling the WhatsApp target", () => {
    const release = {
      ...candidate,
      VERCEL: "1",
      VERCEL_PROJECT_NAME: "cetld-main",
      NEXT_VERCEL_PROJECT_ID: "prj_releaseSynthetic",
      VERCEL_PROJECT_ID: "prj_releaseSynthetic",
      APP_ENV: "production",
      APP_URL: "https://cetldnew.vercel.app",
      DISPATCH_ENABLED: "false",
    };
    expect(hostedWebTarget(release)).toBe(true);
    expect(nextVercelTarget(release)).toBe(false);
    expect(hostedWebTarget({ ...release, VERCEL_PROJECT_NAME: "cetld_new" })).toBe(false);
    expect(hostedWebTarget({ ...release, DISPATCH_ENABLED: "true" })).toBe(false);
    expect(hostedWebTarget({ ...release, APP_URL: "https://elsewhere.example" })).toBe(false);
  });
});
