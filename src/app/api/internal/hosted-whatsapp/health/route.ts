import {
  authorizeHostedWorker,
  hostedWorkerConfig,
} from "@/server/modules/hosted-whatsapp/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const config = hostedWorkerConfig(process.env);
  if (!config || !authorizeHostedWorker(request, config))
    return Response.json({ error: "Not found" }, { status: 404, headers });
  try {
    const { db } = await import("@/server/db/client");
    const { readHostedWorkerHealth } =
      await import("@/server/modules/hosted-whatsapp/worker");
    const health = await readHostedWorkerHealth(db, config);
    return Response.json(health, {
      status: health.revisionOk ? 200 : 503,
      headers,
    });
  } catch {
    return Response.json(
      { error: "Worker unavailable" },
      { status: 503, headers },
    );
  }
}
