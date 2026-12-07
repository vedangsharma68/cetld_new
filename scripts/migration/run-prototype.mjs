import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";

const databaseDir = await mkdtemp(join(tmpdir(), "cetld-prototype-"));
const url = "postgresql://fixture:synthetic@127.0.0.1:6543/postgres";
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
  CETLD_TEST_CHROMIUM: process.env.CETLD_TEST_CHROMIUM,
  MIGRATION_EVIDENCE_DIR: process.env.MIGRATION_EVIDENCE_DIR,
  DISPLAY: process.env.DISPLAY,
  PWDEBUG: process.env.PWDEBUG,
  HTTP_PROXY: process.env.HTTP_PROXY,
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  NO_PROXY: process.env.NO_PROXY,
  http_proxy: process.env.http_proxy,
  https_proxy: process.env.https_proxy,
  no_proxy: process.env.no_proxy,
  DATABASE_URL: url,
  DIRECT_URL: "postgresql://fixture:synthetic@127.0.0.1:5432/postgres",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "synthetic-test-only",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_Y2xlcmsuY2V0bGQuaW52YWxpZCQ",
  CLERK_SECRET_KEY: "sk_live_synthetic_clerk_bundle_only",
  APP_URL: "http://localhost:3107",
  APP_ENV: "test",
  DISPATCH_ENABLED: "false",
  LOG_LEVEL: "silent",
  NEXT_TELEMETRY_DISABLED: "1",
};
const run = (file, args) => execFileSync(file, args, { env, stdio: "inherit" });
const pg = new EmbeddedPostgres({
  databaseDir,
  user: "fixture",
  password: "synthetic",
  port: 6543,
  autoRehydrateSymlinks: true,
  onLog() {},
});

try {
  run("npm", ["run", "build"]);
  await pg.initialise();
  await pg.start();
  try {
    const sql = postgres(url, { max: 1, onnotice() {} });
    const directory = "src/server/db/migrations";
    try {
      for (const file of (await readdir(directory)).sort()) {
        if (file.endsWith(".sql")) {
          await sql
            .unsafe(await readFile(join(directory, file), "utf8"))
            .simple();
        }
      }
    } finally {
      await sql.end();
    }

    run(process.execPath, [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/migration/seed-local-test.ts",
    ]);
    run("npm", [
      "run",
      "test:e2e",
      "--",
      "entry.spec.ts",
      "customers.spec.ts",
      "invoice-photo.spec.ts",
      "invoices.spec.ts",
      "settings.spec.ts",
    ]);
  } finally {
    await pg.stop();
  }
} finally {
  await rm(databaseDir, { recursive: true, force: true });
}
