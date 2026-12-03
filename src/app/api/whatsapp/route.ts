import { hostedWebhookConfig } from "@/server/modules/hosted-whatsapp/config";
import { handleTestWhatsAppWebhook } from "@/server/modules/workers/whatsapp-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  if (process.env.NEWAPP_HOSTED_WHATSAPP_ENABLED !== "true")
    return handleTestWhatsAppWebhook(request, process.env);
  const config = hostedWebhookConfig(process.env);
  if (!config)
    return Response.json(
      { error: "Webhook unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  const { db } = await import("@/server/db/client");
  const { createHostedWhatsAppWebhook } =
    await import("@/server/modules/hosted-whatsapp/webhook");
  return createHostedWhatsAppWebhook(
    (run) => db.transaction(run),
    config,
  )(request);
}

export const GET = handle;
export const POST = handle;
