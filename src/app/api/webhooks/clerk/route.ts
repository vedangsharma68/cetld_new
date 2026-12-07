import type { NextRequest } from "next/server";
import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { syncClerkIdentity } from "@/server/modules/auth/clerk-identity";
import { verifiedPrimaryEmail } from "@/server/modules/auth/clerk-user";
import { logger } from "@/server/lib/logger";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const signingSecret = process.env.CLERK_WEBHOOK_SIGNING_SECRET;
  if (!signingSecret) return new Response(null, { status: 503, headers });

  const deliveryId = request.headers.get("svix-id");
  if (!deliveryId) return new Response(null, { status: 400, headers });

  let event;
  try {
    event = await verifyWebhook(request, { signingSecret });
  } catch {
    return new Response(null, { status: 400, headers });
  }

  try {
    if (event.type === "user.deleted" && event.data.id) {
      await syncClerkIdentity({ id: event.data.id, deleted: true }, deliveryId);
    } else if (event.type === "user.created" || event.type === "user.updated") {
      const user = event.data;
      await syncClerkIdentity(
        {
          id: user.id,
          email: verifiedPrimaryEmail(
            user.email_addresses.map((address) => ({
              id: address.id,
              email: address.email_address,
              status: address.verification?.status,
            })),
            user.primary_email_address_id,
          ),
          name: [user.first_name, user.last_name].filter(Boolean).join(" "),
          externalId: user.external_id,
          banned: user.banned,
          updatedAt: user.updated_at,
          businessName: user.unsafe_metadata?.businessName,
        },
        deliveryId,
      );
    }
    return new Response(null, { status: 204, headers });
  } catch {
    logger.error({ eventType: event.type }, "Clerk webhook processing failed");
    return new Response(null, { status: 500, headers });
  }
}
