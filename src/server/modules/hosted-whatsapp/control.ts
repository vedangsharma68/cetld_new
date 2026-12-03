import "server-only";
import { eq, sql } from "drizzle-orm";
import { whatsappWorkerControl } from "@/server/db/schema";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import type { HostedWorkerConfig } from "./config";
import type { HostedTx } from "./scope";

export async function hostedWorkerControl(tx: HostedTx, lock = true) {
  const query = tx
    .select()
    .from(whatsappWorkerControl)
    .where(eq(whatsappWorkerControl.id, 1));
  const [control] = await (lock ? query.for("share") : query);
  return control;
}

export function hostedLanes(
  config: HostedWorkerConfig,
  control: Awaited<ReturnType<typeof hostedWorkerControl>>,
) {
  const revisionOk = control?.admissionRevision === expectedAdmissionRevision;
  const worker = config.worker && revisionOk && !control.workerPaused;
  return {
    revisionOk,
    worker,
    service: worker && config.service && !control.servicePaused,
    owner: worker && config.owner && !control.ownerPaused,
    media: worker && config.media && !control.mediaPaused,
    reminders: worker && config.reminders && !control.remindersPaused,
    dispatch: false as const,
  };
}
export type HostedLanes = ReturnType<typeof hostedLanes>;

export async function hostedClock(tx: HostedTx) {
  const [clock] = await tx.execute<{ now: Date | string }>(
    sql`select clock_timestamp() as now`,
  );
  return new Date(clock.now);
}
