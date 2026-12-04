import { z } from "zod";
import { getSessionUser } from "@/server/lib/auth";
import { withHandler } from "@/server/lib/handler";
import { ok } from "@/server/lib/response";
import { readJson } from "@/server/lib/validation";
import {
  acceptWorkspaceInvite,
  inviteCode,
} from "@/server/modules/auth/invite";

export const POST = withHandler(async (request) => {
  const user = await getSessionUser({ refreshIdentity: true });
  const { code } = z
    .object({ code: inviteCode })
    .parse(await readJson(request));
  return ok(await acceptWorkspaceInvite(user.id, code, user.email));
});
