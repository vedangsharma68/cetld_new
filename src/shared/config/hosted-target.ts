const legacySupabaseProject = "mbprssoufdelbszsawwu";
const validRef = /^[a-z0-9]{20}$/;
type Settings = Readonly<Record<string, string | undefined>>;

function url(value: string | undefined) {
  try {
    return new URL(value ?? "");
  } catch {
    return null;
  }
}

function postgresTarget(
  value: string | undefined,
  project: string,
  port: string,
) {
  const parsed = url(value);
  if (
    !parsed ||
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    parsed.port !== port ||
    parsed.pathname !== "/postgres" ||
    !parsed.password ||
    !!parsed.hash ||
    [...parsed.searchParams].some(
      ([key, mode]) => key !== "sslmode" || mode !== "verify-full",
    )
  )
    return false;
  if (port === "5432" && parsed.hostname === `db.${project}.supabase.co`)
    return parsed.username === "postgres";
  return (
    /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(parsed.hostname) &&
    /^[a-z][a-z0-9_]*$/.test(parsed.username.split(".")[0] ?? "") &&
    parsed.username.split(".")[1] === project &&
    parsed.username.split(".").length === 2
  );
}

export function hostedSupabaseProject(env: Settings) {
  const project = env.NEXT_SUPABASE_PROJECT_REF;
  if (
    !project ||
    !validRef.test(project) ||
    project === legacySupabaseProject ||
    ![
      `https://${project}.supabase.co`,
      `https://${project}.supabase.co/`,
    ].includes(env.SUPABASE_URL ?? "") ||
    !postgresTarget(env.DATABASE_URL, project, "6543") ||
    !postgresTarget(env.DIRECT_URL, project, "5432")
  )
    return null;
  return project;
}

function loopback(value: string | undefined) {
  const parsed = url(value);
  return parsed &&
    parsed.hostname === "127.0.0.1" &&
    !parsed.search &&
    !parsed.hash
    ? parsed
    : null;
}

export function loopbackPostgres(value: string | undefined, port: string) {
  const target = loopback(value);
  return (
    !!target &&
    ["postgres:", "postgresql:"].includes(target.protocol) &&
    target.port === port
  );
}

export function candidateConnectionsValid(env: Settings) {
  if (hostedSupabaseProject(env)) return true;
  if (
    env.NEXT_SUPABASE_PROJECT_REF ||
    !["test", "development"].includes(env.APP_ENV ?? "development")
  )
    return false;
  const storage = loopback(env.SUPABASE_URL);
  return (
    loopbackPostgres(env.DATABASE_URL, "6543") &&
    loopbackPostgres(env.DIRECT_URL, "5432") &&
    !!storage &&
    ["http:", "https:"].includes(storage.protocol) &&
    !storage.username &&
    !storage.password &&
    storage.pathname === "/"
  );
}

export function nextVercelTarget(env: Settings) {
  const expected = env.NEXT_VERCEL_PROJECT_ID;
  return (
    env.VERCEL === "1" &&
    /^prj_[a-zA-Z0-9]{6,64}$/.test(expected ?? "") &&
    expected === env.VERCEL_PROJECT_ID &&
    env.VERCEL_PROJECT_NAME === "cetld-next" &&
    ["preview", "production"].includes(env.APP_ENV ?? "") &&
    env.DISPATCH_ENABLED === "false" &&
    !!hostedSupabaseProject(env)
  );
}

export function hostedWebTarget(env: Settings) {
  if (nextVercelTarget(env)) return true;
  const projectId = env.NEXT_VERCEL_PROJECT_ID;
  return (
    env.VERCEL === "1" &&
    /^prj_[a-zA-Z0-9]{6,64}$/.test(projectId ?? "") &&
    projectId === env.VERCEL_PROJECT_ID &&
    env.VERCEL_PROJECT_NAME === "cetld-main" &&
    ["https://cetld-main.vercel.app", "https://cetldnew.vercel.app"].includes(
      env.APP_URL ?? "",
    ) &&
    env.APP_ENV === "production" &&
    env.DISPATCH_ENABLED === "false" &&
    !!hostedSupabaseProject(env)
  );
}
