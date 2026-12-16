import { withHandler } from "@/server/lib/handler";
import { pauseReminders } from "@/server/modules/invoices/reminder-pause.controller";

export const POST = withHandler(pauseReminders);
