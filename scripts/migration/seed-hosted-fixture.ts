import postgres from "postgres";
import { supabasePostgresTls } from "../../src/shared/config/supabase-postgres-tls";
import { getEnv } from "../../src/env";
const env = getEnv();
if (
  env.APP_ENV === "production" ||
  new URL(env.SUPABASE_URL).hostname !== "tgkpysathmrsngoavsqh.supabase.co"
)
  throw Error("Isolated app-dev only");
const clerkUserId = process.env.CETLD_HOSTED_FIXTURE_CLERK_USER_ID;
if (!clerkUserId || !/^user_[a-zA-Z0-9]+$/.test(clerkUserId))
  throw Error("An isolated Clerk fixture user ID is required");
const sql = postgres(env.DATABASE_URL, {
  max: 1,
  prepare: false,
  ssl: supabasePostgresTls,
});
try {
  await sql.begin(async (tx) => {
    await tx`insert into users(id,email,name,role,clerk_user_id,email_verified_at) values('00000000-0000-4000-8000-000000000011','hosted-fixture@example.invalid','Isolated Hosted Fixture','member',${clerkUserId},now())`;
    await tx`insert into workspaces(id,name,owner_id) values('00000000-0000-4000-8000-000000000012','Isolated Hosted Fixture','00000000-0000-4000-8000-000000000011')`;
    await tx`insert into workspace_members(workspace_id,user_id,role) values('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000011','owner')`;
  });
} finally {
  await sql.end();
}
