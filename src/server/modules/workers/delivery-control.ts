import "server-only";
import { eq } from "drizzle-orm";
import { expectedAdmissionRevision } from "../../../../automation/whatsapp/admission-revision.mjs";
import type { WorkerEnv } from "./config";
import { openWorkerDatabase, type WorkerTx } from "./db";
import { deliveryControl } from "./schema";

export class FixtureDeliveryUnavailable extends Error {
  constructor(
    readonly code: "DELIVERY_PAUSED" | "ADMISSION_REVISION_MISMATCH",
  ) {
    super(code);
  }
}

export async function assertFixtureDelivery(tx: WorkerTx, allowPaused = false) {
  const [control] = await tx
    .select()
    .from(deliveryControl)
    .where(eq(deliveryControl.id, 1))
    .for("share");
  if (control?.admissionRevision !== expectedAdmissionRevision)
    throw new FixtureDeliveryUnavailable("ADMISSION_REVISION_MISMATCH");
  if (control.paused && !allowPaused)
    throw new FixtureDeliveryUnavailable("DELIVERY_PAUSED");
}

// Pausing blocks at the same database fence the fake handoff holds. A
// mismatched build can pause, but only a matching build can resume.
export async function setFixtureDeliveryPaused(
  env: WorkerEnv,
  paused: boolean,
) {
  const { db, close } = openWorkerDatabase(env);
  try {
    return await db.transaction(async (tx) => {
      const [control] = await tx
        .select()
        .from(deliveryControl)
        .where(eq(deliveryControl.id, 1))
        .for("update");
      if (
        !control ||
        (!paused && control.admissionRevision !== expectedAdmissionRevision)
      )
        throw new FixtureDeliveryUnavailable("ADMISSION_REVISION_MISMATCH");
      await tx
        .update(deliveryControl)
        .set({ paused })
        .where(eq(deliveryControl.id, 1));
      return { paused };
    });
  } finally {
    await close();
  }
}
