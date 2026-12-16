import "server-only";
import { businessSettingsQuerySchema } from "@/shared/schemas/settings.schema";
import { updateAutomationSettingsSchema } from "@/shared/schemas/automation-settings.schema";
import { getSessionUser } from "@/server/lib/auth";
import { readJson } from "@/server/lib/validation";
import { ok } from "@/server/lib/response";
import { automationSettingsService } from "./automation-settings.service";

export const automationSettingsController = {
  async read(request: Request) {
    const user = await getSessionUser();
    const { workspaceId } = businessSettingsQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return ok(await automationSettingsService.read(user.id, workspaceId));
  },
  async update(request: Request) {
    const user = await getSessionUser();
    return ok(
      await automationSettingsService.update(
        user.id,
        updateAutomationSettingsSchema.parse(await readJson(request)),
      ),
    );
  },
};
