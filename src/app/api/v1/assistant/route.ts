import { withHandler } from "@/server/lib/handler";
import { assistantInsightController } from "@/server/modules/assistant/assistant-insights.controller";
export const GET = withHandler(assistantInsightController.list);
export const POST = withHandler(assistantInsightController.ask);
