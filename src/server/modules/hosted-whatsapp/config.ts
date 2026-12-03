import "server-only";
import { z } from "zod";

const hosted = z.object({
  NEWAPP_HOSTED_WHATSAPP_PROJECT: z.string().regex(/^[a-z0-9]{20}$/),
  NEWAPP_HOSTED_WHATSAPP_APP_SECRET: z.string().min(32),
  NEWAPP_HOSTED_WHATSAPP_VERIFY_TOKEN: z.string().min(32),
  DATABASE_URL: z.url(),
  SUPABASE_URL: z.url(),
});

export function hostedWebhookConfig(env: NodeJS.ProcessEnv) {
  const result = hosted.safeParse(env);
  if (
    !result.success ||
    !["preview", "production"].includes(env.APP_ENV ?? "") ||
    env.DISPATCH_ENABLED !== "false"
  )
    return null;
  const data = result.data;
  const database = new URL(data.DATABASE_URL);
  const origin = new URL(data.SUPABASE_URL).origin;
  const project = data.NEWAPP_HOSTED_WHATSAPP_PROJECT;
  // Match both the transaction pooler username and Storage project.
  if (
    project === "mbprssoufdelbszsawwu" ||
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    [...database.searchParams.entries()].some(
      ([key, value]) =>
        key !== "sslmode" || !["require", "verify-full"].includes(value),
    ) ||
    !/\.pooler\.supabase\.com$/.test(database.hostname) ||
    database.port !== "6543" ||
    database.pathname !== "/postgres" ||
    !database.username.endsWith("." + project) ||
    origin !== `https://${project}.supabase.co`
  )
    return null;
  return {
    appSecret: data.NEWAPP_HOSTED_WHATSAPP_APP_SECRET,
    verifyToken: data.NEWAPP_HOSTED_WHATSAPP_VERIFY_TOKEN,
  };
}
