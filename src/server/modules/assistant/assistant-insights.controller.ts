import "server-only";
import { assistantInsightInput } from "@/shared/schemas/assistant-insights.schema";
import { businessSettingsQuerySchema } from "@/shared/schemas/settings.schema";
import { getSessionUser } from "@/server/lib/auth";
import { readJson } from "@/server/lib/validation";
import { ok } from "@/server/lib/response";
import { assistantInsightService } from "./assistant-insights.service";

export const assistantInsightController = {
  async list(request: Request) {
    const user = await getSessionUser();
    const { workspaceId } = businessSettingsQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return ok(await assistantInsightService.list(user.id, workspaceId));
  },
  async ask(request: Request) {
    const user = await getSessionUser();
    return ok(
      await assistantInsightService.ask(
        user.id,
        assistantInsightInput.parse(await readJson(request)),
      ),
    );
  },
};
