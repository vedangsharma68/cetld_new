import "server-only";
import { eq, sql } from "drizzle-orm";
import {
  invoices,
  whatsappDeliveries,
  whatsappReminderApprovals,
  workspaceSettings,
} from "@/server/db/schema";
import {
  withWorkspaceOwner,
  type OwnerTx,
} from "@/server/modules/workspaces/owner.repository";

export const automationColumns = {
  followUp: workspaceSettings.followUpPreferences,
  ownerReply: workspaceSettings.ownerBotPreferences,
  timezone: workspaceSettings.defaultTimezone,
  businessName: workspaceSettings.businessName,
  ownerNumberOnFile: sql<boolean>`${workspaceSettings.whatsappOwnerPhone} is not null`,
};

export function withAutomationOwner<T>(
  userId: string,
  workspaceId: string,
  write: boolean,
  run: (tx: OwnerTx) => Promise<T>,
) {
  return withWorkspaceOwner(
    userId,
    workspaceId,
    "Automation settings",
    async (tx) => {
      if (write)
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId}, 47))`,
        );
      return run(tx);
    },
  );
}

export async function readAutomationSettings(tx: OwnerTx, workspaceId: string) {
  const [row] = await tx
    .select(automationColumns)
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId));
  return row ?? null;
}

// The invoice lock is also used by final reminder admission. Alter only work
// that has not begun delivery, preserving handoffs and uncertain receipts.
export async function requireWorkspaceReminderReview(
  tx: OwnerTx,
  workspaceId: string,
) {
  await tx.execute(sql`
    with target as materialized (
      select i.id from ${invoices} i
      where i.workspace_id = ${workspaceId} and (
        (i.deleted_at is null and (i.followup_state = 'scheduled' or i.next_follow_up_at is not null))
        or exists (
          select 1 from ${whatsappReminderApprovals} a
          where a.workspace_id = i.workspace_id and a.invoice_id = i.id
            and a.state in ('approved', 'queued')
        )
        or exists (
          select 1 from ${whatsappDeliveries} d
          where d.workspace_id = i.workspace_id and d.invoice_id = i.id
            and d.kind = 'reminder' and d.state = 'queued'
        )
      ) order by i.id for update of i
    ), paused as (
      update ${invoices} i
      set followup_state = case when i.followup_state = 'cancelled' then 'cancelled' else 'paused' end,
        next_follow_up_at = null, automation_version = i.automation_version + 1,
        metadata = i.metadata || jsonb_build_object(
          'followup_state', case when i.followup_state = 'cancelled' then 'cancelled' else 'paused' end,
          'next_follow_up_at', null
        )
      from target t where t.id = i.id and i.workspace_id = ${workspaceId}
        and i.deleted_at is null and (i.followup_state = 'scheduled' or i.next_follow_up_at is not null)
    ), approvals as (
      update ${whatsappReminderApprovals} a set state = 'blocked'
      from target t where t.id = a.invoice_id and a.workspace_id = ${workspaceId}
        and a.state in ('approved', 'queued')
    ), deliveries as (
      update ${whatsappDeliveries} d set state = 'blocked', result_code = 'FOLLOWUP_SETTINGS_CHANGED'
      from target t where t.id = d.invoice_id and d.workspace_id = ${workspaceId}
        and d.kind = 'reminder' and d.state = 'queued'
    )
    select count(*) from target
  `);
  // Read a fresh snapshot after waiting on invoice locks. A handoff that began
  // while we were waiting may not be visible in the update statement snapshot.
  return reminderDeliveryMayStillArrive(tx, workspaceId);
}

export async function reminderDeliveryMayStillArrive(
  tx: OwnerTx,
  workspaceId: string,
) {
  const [result] = await tx.execute<{ mayStillArrive: boolean }>(sql`
    select exists (
      select 1 from ${whatsappDeliveries} d where d.workspace_id = ${workspaceId}
        and d.kind = 'reminder' and d.state in ('handoff', 'ambiguous', 'accepted')
    ) as "mayStillArrive"
  `);
  return result?.mayStillArrive ?? false;
}
