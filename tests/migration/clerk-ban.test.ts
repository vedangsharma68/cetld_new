import { beforeEach, expect, it, vi } from "vitest";

const { session, markPending, banUser, sync } = vi.hoisted(() => ({
  session: vi.fn(),
  markPending: vi.fn(),
  banUser: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ users: { banUser } }),
}));
vi.mock("@/server/lib/auth", async (load) => ({
  ...(await load<typeof import("@/server/lib/auth")>()),
  getSessionUser: session,
}));
vi.mock("@/server/db/client", () => ({
  db: { update: () => ({ set: markPending }) },
}));
vi.mock("@/server/modules/auth/clerk-identity", () => ({
  syncClerkIdentity: sync,
}));

import { POST } from "@/app/api/v1/admin/users/[id]/ban/route";
import { UnauthorizedError } from "@/server/lib/errors";

const id = "22222222-2222-4222-8222-222222222222";
const request = () =>
  new Request("http://localhost:3000/api/v1/admin/users/" + id + "/ban", {
    method: "POST",
    headers: { origin: "http://localhost:3000" },
  });
const context = { params: Promise.resolve({ id }) };
const localAdmin = {
  id: "11111111-1111-4111-8111-111111111111",
  role: "admin",
};

beforeEach(() => {
  vi.resetAllMocks();
  session.mockResolvedValue(localAdmin);
  markPending.mockReturnValue({
    where: () => ({
      returning: async () => [{ clerkUserId: "user_ban_target" }],
    }),
  });
  banUser.mockResolvedValue({
    id: "user_ban_target",
    banned: true,
    updatedAt: 1,
    emailAddresses: [],
  });
});

it("returns 401 and 403 before attempting a ban", async () => {
  session.mockRejectedValueOnce(new UnauthorizedError());
  expect((await POST(request(), context)).status).toBe(401);
  session.mockResolvedValueOnce({ ...localAdmin, role: "viewer" });
  expect((await POST(request(), context)).status).toBe(403);
  expect(markPending).not.toHaveBeenCalled();
  expect(banUser).not.toHaveBeenCalled();
});

it("blocks local access before asking Clerk to revoke every session", async () => {
  expect((await POST(request(), context)).status).toBe(204);
  expect(markPending).toHaveBeenCalledWith({
    clerkBanPending: true,
    clerkWebhookBanPending: false,
  });
  expect(markPending.mock.invocationCallOrder[0]).toBeLessThan(
    banUser.mock.invocationCallOrder[0],
  );
  expect(banUser).toHaveBeenCalledWith("user_ban_target");
  expect(sync).toHaveBeenCalledWith(
    expect.objectContaining({ id: "user_ban_target", banned: true }),
  );
});

it("keeps a failed provider ban locally blocked so the admin can retry", async () => {
  banUser.mockRejectedValueOnce(new Error("provider unavailable"));
  expect((await POST(request(), context)).status).toBe(500);
  expect(markPending).toHaveBeenCalledWith({
    clerkBanPending: true,
    clerkWebhookBanPending: false,
  });
  expect(sync).not.toHaveBeenCalled();
  expect((await POST(request(), context)).status).toBe(204);
});
