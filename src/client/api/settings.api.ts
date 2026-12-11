import type {
  AutomationSettingsResult,
  AutomationSettingsUpdate,
  AutomationSettingsView,
} from "@/shared/schemas/automation-settings.schema";
import { http } from "./http";
import type {
  BusinessSettingsView,
  UpdateBusinessSettingsInput,
} from "@/shared/schemas/settings.schema";
export const settingsApi = {
  read: (workspaceId: string) =>
    http<BusinessSettingsView>(
      `/settings?${new URLSearchParams({ workspaceId })}`,
    ),
  update: (input: UpdateBusinessSettingsInput) =>
    http<BusinessSettingsView>("/settings", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
};

export const automationSettingsApi = {
  read: (workspaceId: string) =>
    http<AutomationSettingsView>(
      `/settings/automation?${new URLSearchParams({ workspaceId })}`,
    ),
  update: (input: AutomationSettingsUpdate) =>
    http<AutomationSettingsResult>("/settings/automation", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
};
