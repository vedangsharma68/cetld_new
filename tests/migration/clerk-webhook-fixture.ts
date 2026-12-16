import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

const key = Buffer.from("synthetic-clerk-webhook-key-for-local-tests");
export const clerkWebhookSecret = "whsec_" + key.toString("base64");

export function clerkWebhookRequest(id: string, body: unknown, valid = true) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const payload = JSON.stringify(body);
  const signed = createHmac("sha256", key)
    .update(id + "." + timestamp + "." + payload)
    .digest("base64");
  return new NextRequest("http://localhost:3000/api/webhooks/clerk", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": "v1," + (valid ? signed : "invalid"),
    },
    body: payload,
  });
}
