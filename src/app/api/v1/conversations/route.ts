import { withHandler } from "@/server/lib/handler";
import { getConversations } from "@/server/modules/hosted-whatsapp/conversations.controller";

export const GET = withHandler(getConversations);
