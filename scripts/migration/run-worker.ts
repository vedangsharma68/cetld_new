// Invoke one bounded tick from a local test runner. The CLI is never a cron registration.
import {
  isWorkerName,
  workerEnabled,
} from "../../src/server/modules/workers/config";
import { setFixtureDeliveryPaused } from "../../src/server/modules/workers/delivery-control";
import { runWorker } from "../../src/server/modules/workers/runtime";

const [name, option, ...extra] = process.argv.slice(2);
const pauseOption =
  name === "scheduler" && (option === "--pause" || option === "--resume");
if (
  !name ||
  !isWorkerName(name) ||
  extra.length ||
  (option &&
    !pauseOption &&
    ((name !== "outbound" && name !== "scheduler") || option !== "--fake-send"))
) {
  console.error(
    "Usage: run-worker.ts <scheduler|outbound|inbound|reminders|expiry|retention> [--fake-send|--pause|--resume]",
  );
  process.exitCode = 1;
} else {
  try {
    if (pauseOption && !workerEnabled("scheduler", process.env))
      throw new Error("Fixture scheduler is disabled");
    const result = pauseOption
      ? await setFixtureDeliveryPaused(process.env, option === "--pause")
      : await runWorker(name, process.env, {
          fakeSend: option === "--fake-send",
        });
    console.log(JSON.stringify(result));
    if ("status" in result && result.status === "unavailable")
      process.exitCode = 1;
  } catch {
    console.error("WORKER_TICK_FAILED");
    process.exitCode = 1;
  }
}
