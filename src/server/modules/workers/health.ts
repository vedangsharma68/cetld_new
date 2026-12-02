import "server-only";
import { authorizedWorkerHealth, isWorkerName, type WorkerEnv } from "./config";
import { workerHealth } from "./runtime";

export async function getWorkerHealth(
  request: Request,
  name: string,
  env: WorkerEnv,
) {
  const headers = { "Cache-Control": "no-store" };
  if (!isWorkerName(name) || !authorizedWorkerHealth(request, env))
    return Response.json({ status: "unavailable" }, { status: 404, headers });
  const result = await workerHealth(name, env);
  return Response.json(result, {
    status:
      result.status === "unavailable" || result.status === "degraded"
        ? 503
        : 200,
    headers,
  });
}
