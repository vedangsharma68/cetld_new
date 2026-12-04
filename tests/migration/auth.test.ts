import { beforeEach, expect, it, vi } from "vitest";

const { auth, getUser, rows, sync } = vi.hoisted(() => ({
  auth: vi.fn(),
  getUser: vi.fn(),
  rows: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth,
  clerkClient: async () => ({ users: { getUser } }),
}));
vi.mock("@/server/db/client", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: rows }) }) }),
  },
}));
vi.mock("@/server/modules/auth/clerk-identity", () => ({
  syncClerkIdentity: sync,
}));

import { getSessionUser, requireRole } from "@/server/lib/auth";

const session = { userId: "user_real", sessionId: "sess_real", role: "admin" };
const local = {
  id: "local-uuid",
  email: "test@example.test",
  role: "viewer",
  active: true,
};

const clerkUser = {
  id: session.userId,
  banned: false,
  locked: false,
  deprovisioned: false,
  primaryEmailAddressId: "email_1",
  emailAddresses: [
    {
      id: "email_1",
      emailAddress: local.email,
      verification: { status: "verified" },
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  auth.mockResolvedValue(session);
  rows.mockResolvedValue([local]);
  getUser.mockResolvedValue(clerkUser);
});

it("requires a Clerk user and session before reading app data", async () => {
  auth.mockResolvedValue({ userId: "user_real", sessionId: null });
  await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 401 });
  expect(rows).not.toHaveBeenCalled();
});

it("uses the app UUID and database role, including when Clerk claims a role", async () => {
  const user = await getSessionUser();
  expect(user).toEqual({ id: local.id, email: local.email, role: "viewer" });
  expect(() => requireRole(user, ["admin"])).toThrow(
    expect.objectContaining({ statusCode: 403 }),
  );
  expect(getUser).toHaveBeenCalledWith(session.userId);
});

it("blocks an inactive database user even with a signed-in Clerk session", async () => {
  rows.mockResolvedValue([{ ...local, active: false }]);
  await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
  expect(getUser).not.toHaveBeenCalled();
});

it("reconciles a first session with Clerk and fails closed if it remains unbound", async () => {
  rows.mockResolvedValue([]);
  await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
  expect(getUser).toHaveBeenCalledWith(session.userId);
  expect(sync).toHaveBeenCalledOnce();
});

it.each([{ locked: true }, { banned: true }, { deprovisioned: true }])(
  "blocks an already-open session when Clerk reports %o",
  async (state) => {
    getUser.mockResolvedValue({ ...clerkUser, ...state });
    await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
    expect(sync).not.toHaveBeenCalled();
  },
);

it("fails closed on identity-provider failure", async () => {
  getUser.mockRejectedValue(new Error("provider unavailable"));
  await expect(getSessionUser()).rejects.toThrow("provider unavailable");
  expect(sync).not.toHaveBeenCalled();
});

it("blocks an invitation when reconciliation leaves a superseded email in the database", async () => {
  getUser.mockResolvedValue({
    ...clerkUser,
    emailAddresses: [
      {
        ...clerkUser.emailAddresses[0],
        emailAddress: "new-address@example.test",
      },
    ],
  });
  await expect(getSessionUser({ refreshIdentity: true })).rejects.toMatchObject(
    { statusCode: 403 },
  );
});

it("denies a session when a local ban commits during the Clerk lookup", async () => {
  rows
    .mockResolvedValueOnce([local])
    .mockResolvedValueOnce([{ ...local, active: false }]);
  await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
  expect(sync).not.toHaveBeenCalled();
});
