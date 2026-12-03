import { timingSafeEqual } from "node:crypto";
import { hostedWebhookConfig } from "@/server/modules/hosted-whatsapp/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const secret = process.env.NEWAPP_HOSTED_WHATSAPP_WORKER_SECRET;
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  if (
    process.env.NEWAPP_HOSTED_WHATSAPP_ENABLED !== "true" ||
    !hostedWebhookConfig(process.env) ||
    !secret ||
    secret.length < 32 ||
    supplied.length !== expected.length ||
    !timingSafeEqual(expected, supplied)
  )
    return Response.json({ error: "Not found" }, { status: 404, headers });
  try {
    const { db } = await import("@/server/db/client");
    const { runHostedWhatsAppTick } =
      await import("@/server/modules/hosted-whatsapp/worker");
    return Response.json(await runHostedWhatsAppTick(db), { headers });
  } catch {
    return Response.json(
      { error: "Worker unavailable" },
      { status: 503, headers },
    );
  }
}
