import postgres from "postgres";
import { supabasePostgresTls } from "../../src/shared/config/supabase-postgres-tls";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import {
  hostedSupabaseProject,
  loopbackPostgres,
} from "../../src/shared/config/hosted-target";

const env = process.env;
const [mode, option, project, ...extra] = process.argv.slice(2);
const direct = env.DIRECT_URL;
const local =
  ["development", "test"].includes(env.APP_ENV ?? "development") &&
  loopbackPostgres(direct, "5432");

if (!local) {
  if (
    !["--check", "--apply"].includes(mode) ||
    option !== "--project-ref" ||
    !project ||
    extra.length ||
    hostedSupabaseProject(env) !== project ||
    !["preview", "production"].includes(env.APP_ENV ?? "") ||
    env.DISPATCH_ENABLED !== "false"
  )
    throw new Error("Candidate project identity could not be verified");
  if (mode === "--check") {
    console.log(
      "Candidate migration target matches the pinned Supabase project",
    );
    process.exit(0);
  }
  if (env.APP_ENV === "production" && env.MIGRATION_ALLOW_PRODUCTION !== "yes")
    throw new Error("Production migration is locked pending cutover approval");
} else if (mode || !direct) {
  throw new Error("Local migrations use the explicit loopback database");
}

const client = postgres(direct!, {
  max: 1,
  prepare: false,
  connect_timeout: 5,
  ssl: local ? false : supabasePostgresTls,
});
try {
  await client`select pg_advisory_lock(184239021)`;
  await migrate(drizzle(client), {
    migrationsFolder: "src/server/db/migrations",
  });
} finally {
  await client.end();
}
