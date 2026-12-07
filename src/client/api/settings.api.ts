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
