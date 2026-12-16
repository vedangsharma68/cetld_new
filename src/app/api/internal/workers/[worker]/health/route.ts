import { getWorkerHealth } from "@/server/modules/workers/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ worker: string }> },
) {
  return getWorkerHealth(request, (await context.params).worker, process.env);
}
