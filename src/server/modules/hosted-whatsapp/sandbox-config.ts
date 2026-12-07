import "server-only";
import { z } from "zod";
import {
  hostedSupabaseProject,
  nextVercelTarget,
} from "@/shared/config/hosted-target";
import { hostedWorkerConfig } from "./config";

export const sandboxWabaId = "1478560094082643";
export const sandboxPhoneNumberId = "1399638629889108";
export const sandboxPing = "CETLD SANDBOX PING";
export const sandboxReply = "CETLD sandbox reply received.";

export function sandboxCanaryConfig(env: NodeJS.ProcessEnv) {
  if (
    env.WHATSAPP_SANDBOX_CANARY_ENABLED !== "true" ||
    env.WHATSAPP_WEBHOOK_ENABLED !== "true" ||
    env.WHATSAPP_WORKER_ENABLED !== "true" ||
    env.APP_URL !== "https://cetld-next.vercel.app" ||
    !nextVercelTarget(env) ||
    hostedSupabaseProject(env) !== "tgkpysathmrsngoavsqh" ||
    [
      env.WHATSAPP_SERVICE_REPLIES_ENABLED,
      env.WHATSAPP_OWNER_REVIEW_ENABLED,
      env.WHATSAPP_MEDIA_INTAKE_ENABLED,
      env.WHATSAPP_REMINDERS_ENABLED,
    ].some((flag) => flag !== undefined && flag !== "false")
  )
    return null;
  const worker = hostedWorkerConfig(env);
  const workspace = z.uuid().safeParse(env.WHATSAPP_SANDBOX_WORKSPACE_ID);
  const recipient = env.WHATSAPP_SANDBOX_RECIPIENT;
  if (
    !worker?.mediaAccess ||
    !/^v\d{1,3}\.\d{1,2}$/.test(worker.mediaAccess.graphVersion) ||
    !workspace.success ||
    !recipient ||
    !/^\+[1-9]\d{6,14}$/.test(recipient)
  )
    return null;
  return {
    worker,
    access: worker.mediaAccess,
    workspaceId: workspace.data,
    recipient,
  };
}

export type SandboxCanaryConfig = NonNullable<
  ReturnType<typeof sandboxCanaryConfig>
>;
