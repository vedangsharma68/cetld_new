import { withHandler } from "@/server/lib/handler";
import { assistantProposalController } from "@/server/modules/assistant/assistant-proposals.controller";
export const GET = withHandler(assistantProposalController.list);
export const POST = withHandler(assistantProposalController.act);
