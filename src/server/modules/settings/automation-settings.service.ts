import "server-only";
import { workspaceSettings } from "@/server/db/schema";
import { ConflictError } from "@/server/lib/errors";
import { normalizeFollowUpPreferences } from "../../../../automation/preferences.mjs";
import { mergeFollowUpPreferences } from "../../../../followup-preferences-ui.mjs";
import { normalizeOwnerBotPreferences } from "../../../../automation/whatsapp/bot-preferences.mjs";
import {
  followUpSettingsSchema,
  ownerReplySettingsSchema,
  type AutomationSettingsUpdate,
  type AutomationSettingsView,
} from "@/shared/schemas/automation-settings.schema";
import {
  automationColumns,
  readAutomationSettings,
  reminderDeliveryMayStillArrive,
  requireWorkspaceReminderReview,
  withAutomationOwner,
} from "./automation-settings.repository";

function view(
  row: Awaited<ReturnType<typeof readAutomationSettings>>,
): AutomationSettingsView {
  let followUp: AutomationSettingsView["followUp"] = null;
  try {
    const {
      tone,
      templateButtons,
      firstReminderDays,
      cadenceDays,
      maxReminders,
      weekdays,
      hoursStart,
      hoursEnd,
      escalation,
      pauseOnReply,
      stopOnPayment,
      dailySummary,
      reminderTemplate,
    } = normalizeFollowUpPreferences(row?.followUp, row?.timezone);
    const parsed = followUpSettingsSchema.safeParse({
      tone,
      templateButtons,
      firstReminderDays,
      cadenceDays,
      maxReminders,
      allowedWeekdays: weekdays,
      contactStart: hoursStart,
      contactEnd: hoursEnd,
      escalation,
      pauseOnReply,
      stopOnPayment,
      dailySummary,
      reminderTemplate,
    });
    if (parsed.success) followUp = parsed.data;
  } catch {
    // Malformed imported preferences are not represented as healthy settings.
  }
  return {
    followUp,
    ownerReply: ownerReplySettingsSchema.parse(
      normalizeOwnerBotPreferences(row?.ownerReply),
    ),
    timezone: row?.timezone ?? "Asia/Kolkata",
    businessNamed: Boolean(row?.businessName?.trim()),
    ownerNumberOnFile: row?.ownerNumberOnFile ?? false,
  };
}

export const automationSettingsService = {
  read(userId: string, workspaceId: string) {
    return withAutomationOwner(userId, workspaceId, false, async (tx) =>
      view(await readAutomationSettings(tx, workspaceId)),
    );
  },
  update(userId: string, input: AutomationSettingsUpdate) {
    const { workspaceId } = input;
    return withAutomationOwner(userId, workspaceId, true, async (tx) => {
      const existing = await readAutomationSettings(tx, workspaceId);
      const before = view(existing);
      let mayStillArrive = false;
      if (input.kind === "followUp") {
        if (!before.businessNamed)
          throw new ConflictError(
            "BUSINESS_NAME_REQUIRED",
            "Save a business name before configuring reminders.",
          );
        if (JSON.stringify(before.followUp) === JSON.stringify(input.settings))
          return {
            settings: before,
            mayStillArrive: await reminderDeliveryMayStillArrive(
              tx,
              workspaceId,
            ),
          };
        mayStillArrive = await requireWorkspaceReminderReview(tx, workspaceId);
      }
      const update =
        input.kind === "followUp"
          ? {
              followUpPreferences: mergeFollowUpPreferences(
                existing?.followUp,
                input.settings,
              ),
            }
          : {
              ownerBotPreferences: {
                ...existing?.ownerReply,
                ...input.settings,
              },
            };
      const updatedAt = new Date();
      const [saved] = await tx
        .insert(workspaceSettings)
        .values({ workspaceId, ...update, updatedAt })
        .onConflictDoUpdate({
          target: workspaceSettings.workspaceId,
          set: { ...update, updatedAt },
        })
        .returning(automationColumns);
      return { settings: view(saved ?? null), mayStillArrive };
    });
  },
};
