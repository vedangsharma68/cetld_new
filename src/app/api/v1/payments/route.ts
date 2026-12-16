import { withHandler } from "@/server/lib/handler";
import { historyController } from "@/server/modules/history/history.controller";
export const GET = withHandler(historyController.payments);
