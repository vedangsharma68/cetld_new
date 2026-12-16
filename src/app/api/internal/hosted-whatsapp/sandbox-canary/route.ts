import { authorizeHostedWorker } from "@/server/modules/hosted-whatsapp/config";
import { sandboxCanaryConfig } from "@/server/modules/hosted-whatsapp/sandbox-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const config = sandboxCanaryConfig(process.env);
  if (!config || !authorizeHostedWorker(request, config.worker))
    return Response.json({ error: "Not found" }, { status: 404, headers });
  try {
    const { db } = await import("@/server/db/client");
    const { runSandboxCanary } =
      await import("@/server/modules/hosted-whatsapp/sandbox-canary");
    const status = await runSandboxCanary(db, config);
    return Response.json({ status }, { headers });
  } catch {
    return Response.json(
      { error: "Canary unavailable" },
      { status: 503, headers },
    );
  }
}
