import "server-only";
import { getSessionUser } from "@/server/lib/auth";
import { BadRequestError } from "@/server/lib/errors";
import { ok } from "@/server/lib/response";
import { readJson } from "@/server/lib/validation";
import {
  businessSettingsQuerySchema,
  updateBusinessSettingsSchema,
} from "@/shared/schemas/settings.schema";
import { settingsService } from "./settings.service";
export const settingsController = {
  async read(request: Request) {
    const user = await getSessionUser(),
      parsed = businessSettingsQuerySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams),
      );
    if (!parsed.success)
      throw new BadRequestError("Invalid business settings query");
    return ok(await settingsService.read(user.id, parsed.data.workspaceId));
  },
  async update(request: Request) {
    const user = await getSessionUser();
    const input = updateBusinessSettingsSchema.parse(await readJson(request));
    return ok(await settingsService.update(user.id, input));
  },
};
