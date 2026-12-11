import "server-only";
import { historyFiltersSchema } from "@/shared/schemas/history.schema";
import { getSessionUser } from "@/server/lib/auth";
import { ok } from "@/server/lib/response";
import { historyService } from "./history.service";

function readHistory(kind: keyof typeof historyService) {
  return async (request: Request) => {
    const user = await getSessionUser();
    const filters = historyFiltersSchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return ok(await historyService[kind](user.id, filters));
  };
}

export const historyController = {
  payments: readHistory("payments"),
  activity: readHistory("activity"),
};
