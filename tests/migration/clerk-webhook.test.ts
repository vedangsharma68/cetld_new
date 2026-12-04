import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clerkWebhookRequest,
  clerkWebhookSecret,
} from "./clerk-webhook-fixture";

const sync = vi.hoisted(() => vi.fn());
vi.mock("@/server/modules/auth/clerk-identity", async (load) => ({
  ...(await load<typeof import("@/server/modules/auth/clerk-identity")>()),
  syncClerkIdentity: sync,
}));

import { POST } from "@/app/api/webhooks/clerk/route";

const event = { type: "user.deleted", data: { id: "user_fixture" } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
});
afterEach(() => vi.unstubAllEnvs());

it("rejects unsigned and tampered Clerk events before writing", async () => {
  const url = "http://localhost:3000/api/webhooks/clerk";
  expect((await POST(new NextRequest(url, { method: "POST" }))).status).toBe(
    400,
  );
  expect(
    (await POST(clerkWebhookRequest("msg_invalid", event, false))).status,
  ).toBe(400);
  expect(sync).not.toHaveBeenCalled();
});

it("verifies the Clerk signature and passes its delivery ID to the transaction", async () => {
  expect((await POST(clerkWebhookRequest("msg_delete", event))).status).toBe(
    204,
  );
  expect(sync).toHaveBeenCalledWith(
    { id: "user_fixture", deleted: true },
    "msg_delete",
  );
});

it("returns a retryable failure on a persistence error", async () => {
  sync.mockRejectedValue(new Error("database offline"));
  expect((await POST(clerkWebhookRequest("msg_retry", event))).status).toBe(
    500,
  );
});
