import { handleTestWhatsAppWebhook } from "@/server/modules/workers/whatsapp-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handleTestWhatsAppWebhook(request, process.env);
}

export function POST(request: Request) {
  return handleTestWhatsAppWebhook(request, process.env);
}
