import "server-only";
import { assistantProposalInput } from "@/shared/schemas/assistant-proposals.schema";
import { businessSettingsQuerySchema } from "@/shared/schemas/settings.schema";
import { getSessionUser } from "@/server/lib/auth";
import { readJson } from "@/server/lib/validation";
import { ok } from "@/server/lib/response";
import { assistantProposalService } from "./assistant-proposals.service";

export const assistantProposalController = {
  async list(request: Request) {
    const user = await getSessionUser();
    const { workspaceId } = businessSettingsQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return ok(await assistantProposalService.list(user.id, workspaceId));
  },
  async act(request: Request) {
    const user = await getSessionUser();
    return ok(
      await assistantProposalService.act(
        user.id,
        assistantProposalInput.parse(await readJson(request)),
      ),
    );
  },
};
