import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { hostedSupabaseProject } from "../../src/shared/config/hosted-target";

const env = process.env;
const [mode, option, project, ...extra] = process.argv.slice(2);
const direct = env.DIRECT_URL;
let target: URL | null = null;
try {
  if (direct) target = new URL(direct);
} catch {
  throw new Error("Invalid migration connection configuration");
}
const local =
  ["development", "test"].includes(env.APP_ENV ?? "development") &&
  target?.hostname === "127.0.0.1" &&
  target.port === "5432" &&
  target.search === "" &&
  target.hash === "" &&
  ["postgres:", "postgresql:"].includes(target.protocol);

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
  ssl: local ? false : "verify-full",
});
try {
  await client`select pg_advisory_lock(184239021)`;
  await migrate(drizzle(client), {
    migrationsFolder: "src/server/db/migrations",
  });
} finally {
  await client.end();
}
