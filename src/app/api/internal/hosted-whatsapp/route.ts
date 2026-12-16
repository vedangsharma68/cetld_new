import {
  authorizeHostedWorker,
  hostedWorkerConfig,
} from "@/server/modules/hosted-whatsapp/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const config = hostedWorkerConfig(process.env);
  if (!config?.worker || !authorizeHostedWorker(request, config))
    return Response.json({ error: "Not found" }, { status: 404, headers });
  try {
    const { db } = await import("@/server/db/client");
    const { runHostedWhatsAppTick } =
      await import("@/server/modules/hosted-whatsapp/worker");
    const result = await runHostedWhatsAppTick(db, config);
    return Response.json(result, {
      status: result.revisionOk ? 200 : 503,
      headers,
    });
  } catch {
    return Response.json(
      { error: "Worker unavailable" },
      { status: 503, headers },
    );
  }
}
