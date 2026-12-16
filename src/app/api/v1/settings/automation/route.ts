import { withHandler } from "@/server/lib/handler";
import { automationSettingsController } from "@/server/modules/settings/automation-settings.controller";
export const GET = withHandler(automationSettingsController.read);
export const PATCH = withHandler(automationSettingsController.update);
