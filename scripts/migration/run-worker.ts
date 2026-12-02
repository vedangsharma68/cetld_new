// Invoke one bounded tick from a local test runner. The CLI is never a cron registration.
import { isWorkerName } from "../../src/server/modules/workers/config";
import { runWorker } from "../../src/server/modules/workers/runtime";

const [name, option, ...extra] = process.argv.slice(2);
if (
  !name ||
  !isWorkerName(name) ||
  extra.length ||
  (option && (name !== "outbound" || option !== "--fake-send"))
) {
  console.error(
    "Usage: run-worker.ts <outbound|inbound|reminders|expiry|retention> [--fake-send]",
  );
  process.exitCode = 1;
} else {
  try {
    console.log(
      JSON.stringify(
        await runWorker(name, process.env, {
          fakeSend: option === "--fake-send",
        }),
      ),
    );
  } catch {
    console.error("WORKER_TICK_FAILED");
    process.exitCode = 1;
  }
}
