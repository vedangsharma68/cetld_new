import { withHandler } from "@/server/lib/handler";
import { reviewPhoto } from "@/server/modules/invoices/photo-review.controller";

export const maxDuration = 60;
export const POST = withHandler(reviewPhoto);
