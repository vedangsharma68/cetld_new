import "server-only";
import { timingSafeEqual } from "node:crypto";
import {
  hostedSupabaseProject,
  nextVercelTarget,
} from "@/shared/config/hosted-target";

export function hostedWebhookConfig(env: NodeJS.ProcessEnv) {
  const appSecret = env.WHATSAPP_APP_SECRET;
  const verifyToken = env.WHATSAPP_VERIFY_TOKEN;
  if (
    !["preview", "production"].includes(env.APP_ENV ?? "") ||
    env.DISPATCH_ENABLED !== "false" ||
    !hostedSupabaseProject(env) ||
    (env.VERCEL === "1" && !nextVercelTarget(env)) ||
    !appSecret ||
    appSecret.length < 32 ||
    !verifyToken ||
    verifyToken.length < 32
  )
    return null;
  return { appSecret, verifyToken };
}

export function hostedWorkerConfig(env: NodeJS.ProcessEnv) {
  const webhook = hostedWebhookConfig(env);
  const secret = env.CRON_SECRET;
  if (!webhook || !secret || secret.length < 32) return null;
  const mediaToken = env.WHATSAPP_ACCESS_TOKEN;
  const graphVersion = env.WHATSAPP_GRAPH_API_VERSION;
  const media = env.WHATSAPP_MEDIA_INTAKE_ENABLED === "true";
  if (
    media &&
    (!mediaToken ||
      !graphVersion ||
      !/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(graphVersion))
  )
    return null;
  return {
    ...webhook,
    secret,
    worker: env.WHATSAPP_WORKER_ENABLED === "true",
    service: env.WHATSAPP_SERVICE_REPLIES_ENABLED === "true",
    owner: env.WHATSAPP_OWNER_REVIEW_ENABLED === "true",
    media,
    reminders: env.WHATSAPP_REMINDERS_ENABLED === "true",
    mediaAccess:
      mediaToken && graphVersion ? { token: mediaToken, graphVersion } : null,
  };
}

export type HostedWorkerConfig = NonNullable<
  ReturnType<typeof hostedWorkerConfig>
>;

export function authorizeHostedWorker(
  request: Request,
  config: HostedWorkerConfig | null,
) {
  if (!config) return false;
  const expected = Buffer.from(`Bearer ${config.secret}`);
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}
