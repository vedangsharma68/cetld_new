import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { POST as acceptInvite } from "@/app/api/v1/invites/accept/route";
import { POST as clerkWebhook } from "@/app/api/webhooks/clerk/route";
import * as schema from "@/server/db/schema";
import { getSessionUser } from "@/server/lib/auth";
import { createHostedWhatsAppWebhook } from "@/server/modules/hosted-whatsapp/webhook";
import { handleTestWhatsAppWebhook } from "@/server/modules/workers/whatsapp-webhook";
import {
  inbox,
  recipients,
  suppressions,
} from "@/server/modules/workers/schema";
import { createNativePostgresFixture } from "../fixtures/native-postgres.mjs";
import {
  clerkWebhookRequest,
  clerkWebhookSecret,
} from "./clerk-webhook-fixture";

const { clerkAuth, clerkGetUser } = vi.hoisted(() => ({
  clerkAuth: vi.fn(),
  clerkGetUser: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", async (load) => ({
  ...(await load<typeof import("@clerk/nextjs/server")>()),
  auth: clerkAuth,
  clerkClient: async () => ({ users: { getUser: clerkGetUser } }),
}));
vi.mock("@/server/db/client", () => ({
  get db() {
    return db;
  },
}));

let pg: Awaited<ReturnType<typeof createNativePostgresFixture>> | undefined;
let client: ReturnType<typeof postgres> | undefined;
let db: PostgresJsDatabase<typeof schema>;
let dsn: string;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const entry = require.resolve(
    `@embedded-postgres/${process.platform}-${process.arch}`,
  );
  execFileSync(process.execPath, [
    resolve(entry, "../../scripts/hydrate-symlinks.js"),
  ]);

  const listener = createServer();
  await new Promise<void>((done, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", done);
  });
  const address = listener.address();
  await new Promise<void>((done, reject) =>
    listener.close((error) => (error ? reject(error) : done())),
  );
  if (!address || typeof address === "string")
    throw new Error("No loopback port");
  pg = await createNativePostgresFixture({ port: address.port });
  await pg.initialise();
  await pg.start();

  const credentials = (
    pg as typeof pg & {
      getPgClient(): { user: string; password: string };
    }
  ).getPgClient();
  const url = new URL("postgresql://127.0.0.1/postgres");
  url.username = credentials.user;
  url.password = credentials.password;
  url.port = String(address.port);
  const admin = postgres(url.toString());
  try {
    await admin`create database cetld_workers_test`;
  } finally {
    await admin.end();
  }
  url.pathname = "/cetld_workers_test";
  dsn = url.toString();
  client = postgres(dsn, { prepare: false, onnotice: () => {} });
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "src/server/db/migrations" });
  await migrate(db, {
    migrationsFolder: "src/server/modules/workers/migrations",
    migrationsSchema: "worker_fixture_history",
  });
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
}, 45_000);

afterEach(() => {
  clerkAuth.mockReset();
  clerkGetUser.mockReset();
});

afterAll(async () => {
  try {
    await client?.end();
  } finally {
    vi.unstubAllEnvs();
    await pg?.stop();
  }
});

function identity(
  id: string,
  email: string,
  updatedAt: number,
  banned = false,
) {
  return { id, email, updatedAt, banned };
}

function deliverClerk(
  snapshot: ReturnType<typeof identity>,
  deliveryId = `msg_${randomUUID()}`,
) {
  return clerkWebhook(
    clerkWebhookRequest(deliveryId, {
      type: "user.updated",
      data: {
        id: snapshot.id,
        banned: snapshot.banned,
        updated_at: snapshot.updatedAt,
        primary_email_address_id: "primary",
        email_addresses: [
          {
            id: "primary",
            email_address: snapshot.email,
            verification: { status: "verified" },
          },
        ],
      },
    }),
  );
}

function clerkUser(snapshot: ReturnType<typeof identity>) {
  return {
    id: snapshot.id,
    banned: snapshot.banned,
    locked: false,
    deprovisioned: false,
    updatedAt: snapshot.updatedAt,
    primaryEmailAddressId: "primary",
    emailAddresses: [
      {
        id: "primary",
        emailAddress: snapshot.email,
        verification: { status: "verified" },
      },
    ],
  };
}

it("keeps a newer signed ban pending when Clerk returns an older unbanned snapshot", async () => {
  const snapshot = identity(
    "user_pending_ban_regression",
    "pending-ban@example.test",
    Date.now(),
  );
  expect((await deliverClerk(snapshot)).status).toBe(204);
  clerkAuth.mockResolvedValue({
    userId: snapshot.id,
    sessionId: "sess_pending_ban",
  });
  clerkGetUser.mockRejectedValue(new Error("Clerk unavailable"));

  const firstBan = { ...snapshot, banned: true };
  expect((await deliverClerk(firstBan)).status).toBe(500);

  const newerBan = { ...firstBan, updatedAt: snapshot.updatedAt + 2 };
  const deliveryId = "msg_newer_pending_ban";
  expect((await deliverClerk(newerBan, deliveryId)).status).toBe(500);

  const lagging = { ...snapshot, updatedAt: snapshot.updatedAt + 1 };
  clerkGetUser.mockResolvedValue(clerkUser(lagging));
  expect((await deliverClerk(lagging)).status).toBe(204);
  await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
  expect(
    await db
      .select()
      .from(schema.clerkIdentitySync)
      .where(eq(schema.clerkIdentitySync.clerkUserId, snapshot.id)),
  ).toMatchObject([{ updatedAtMs: newerBan.updatedAt }]);
  expect(
    await db
      .select()
      .from(schema.clerkWebhookReceipts)
      .where(eq(schema.clerkWebhookReceipts.id, deliveryId)),
  ).toEqual([]);

  clerkGetUser.mockResolvedValue(
    clerkUser({ ...snapshot, updatedAt: snapshot.updatedAt + 3 }),
  );
  expect((await deliverClerk(newerBan, deliveryId)).status).toBe(204);
  expect(await getSessionUser()).toMatchObject({ email: snapshot.email });
});

it("checks the verified email under the identity lock before accepting an invite", async () => {
  const previous = identity(
    "user_invite_email_regression",
    "invite-previous@example.test",
    Date.now(),
  );
  const current = { ...previous, email: "invite-current@example.test" };
  expect((await deliverClerk(previous)).status).toBe(204);
  const [invitee] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.clerkUserId, previous.id));
  const [owner] = await db
    .insert(schema.users)
    .values({ email: "invite-workspace-owner@example.test" })
    .returning();
  const [workspace] = await db
    .insert(schema.workspaces)
    .values({ ownerId: owner.id, name: "Invite workspace" })
    .returning();
  const codeHash = (code: string) =>
    createHash("sha256").update(code).digest("hex");
  const previousCode = "5".repeat(64);
  const currentCode = "6".repeat(64);
  await db.insert(schema.signupInvites).values(
    [
      [previous.email, previousCode],
      [current.email, currentCode],
    ].map(([email, code]) => ({
      email,
      codeHash: codeHash(code),
      expiresAt: new Date(Date.now() + 60_000),
      workspaceId: workspace.id,
    })),
  );
  clerkAuth.mockResolvedValue({
    userId: previous.id,
    sessionId: "sess_invite_email",
  });
  clerkGetUser
    .mockImplementationOnce(async () => {
      const stale = clerkUser(previous);
      expect((await deliverClerk(current)).status).toBe(204);
      return stale;
    })
    .mockResolvedValue(clerkUser(current));

  const accept = (code: string) =>
    acceptInvite(
      new Request("http://localhost:3000/api/v1/invites/accept", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ code }),
      }),
      { params: Promise.resolve({}) },
    );
  expect((await accept(previousCode)).status).toBe(403);
  expect(clerkGetUser).toHaveBeenCalledWith(previous.id);
  expect(
    await db.select().from(schema.users).where(eq(schema.users.id, invitee.id)),
  ).toMatchObject([
    { email: current.email, emailVerifiedAt: expect.any(Date) },
  ]);
  expect(
    await db
      .select()
      .from(schema.signupInvites)
      .where(eq(schema.signupInvites.codeHash, codeHash(previousCode))),
  ).toMatchObject([{ consumedAt: null, consumedBy: null }]);
  expect((await accept(currentCode)).status).toBe(200);
  expect(
    await db
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.workspaceId, workspace.id)),
  ).toMatchObject([{ userId: invitee.id, role: "member" }]);
});

it.each(["hosted", "fixture"] as const)(
  "does not turn a banned owner's bare cancel into an opt-out in %s intake",
  async (lane) => {
    const snapshot = identity(
      `user_cancel_${lane}`,
      `cancel-${lane}@example.test`,
      Date.now(),
    );
    expect((await deliverClerk(snapshot)).status).toBe(204);
    const [owner] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.clerkUserId, snapshot.id));
    const [workspace] = await db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.ownerId, owner.id));
    const verifiedAt = new Date(Date.now() - 10_000);
    const phone = lane === "hosted" ? "+12025550161" : "+12025550162";
    const wabaId = "3141592653";
    const phoneNumberId = lane === "hosted" ? "2718281828" : "2718281829";
    const appSecret = randomUUID();
    const verifyToken = randomUUID();
    const hosted = createHostedWhatsAppWebhook((run) => db.transaction(run), {
      appSecret,
      verifyToken,
    });
    const fixture = (request: Request) =>
      handleTestWhatsAppWebhook(request, {
        APP_ENV: "test",
        NEWAPP_WORKER_DATABASE_URL: dsn,
        NEWAPP_WORKER_INBOUND: "true",
        NEWAPP_WHATSAPP_WEBHOOK: "true",
        NEWAPP_WHATSAPP_APP_SECRET: appSecret,
        NEWAPP_WHATSAPP_VERIFY_TOKEN: verifyToken,
        NEWAPP_WHATSAPP_WABA_ID: wabaId,
        NEWAPP_WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
        NEWAPP_WHATSAPP_FIXTURE_WORKSPACE_ID: workspace.id,
      });
    const [account] = await db
      .insert(schema.whatsappAccounts)
      .values({
        workspaceId: workspace.id,
        wabaId,
        phoneNumberId,
        intakeEnabled: true,
        intakeSince: verifiedAt,
      })
      .returning();
    if (lane === "hosted") {
      await db.insert(schema.whatsappRecipients).values({
        accountId: account.id,
        workspaceId: workspace.id,
        ownerId: owner.id,
        phone,
        verifiedAt,
        verificationReference: "owner fixture",
      });
    } else {
      await db.insert(recipients).values({
        workspaceId: workspace.id,
        ownerId: owner.id,
        fixturePhone: phone,
        verificationId: randomUUID(),
        verifiedAt,
      });
    }
    const send = async (text: string) => {
      const id = randomUUID();
      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: wabaId,
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  messages: [
                    {
                      id,
                      type: "text",
                      from: phone.slice(1),
                      text: { body: text },
                      timestamp: String(Math.floor(Date.now() / 1_000)),
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const signature = createHmac("sha256", appSecret)
        .update(body)
        .digest("hex");
      const request = new Request("http://localhost:3000/api/whatsapp", {
        method: "POST",
        body,
        headers: { "x-hub-signature-256": `sha256=${signature}` },
      });
      expect(
        (await (lane === "hosted" ? hosted : fixture)(request)).status,
      ).toBe(200);
      return id;
    };
    const phoneSuppressions = () =>
      lane === "hosted"
        ? db
            .select()
            .from(schema.whatsappSuppressions)
            .where(eq(schema.whatsappSuppressions.accountId, account.id))
        : db.select().from(suppressions).where(eq(suppressions.phone, phone));

    const setBan = async (banned: boolean, offset: number) => {
      expect(
        (
          await deliverClerk({
            ...snapshot,
            banned,
            updatedAt: snapshot.updatedAt + offset,
          })
        ).status,
      ).toBe(204);
    };
    await db
      .update(schema.users)
      .set({ clerkBanPending: true })
      .where(eq(schema.users.id, owner.id));
    await send("cancel");
    expect(await phoneSuppressions()).toEqual([]);
    await setBan(true, 1);
    const canceled = await send("Cancel!");
    expect(await phoneSuppressions()).toEqual([]);
    await setBan(false, 2);
    const resumed = await send("cancel");
    if (lane === "hosted") {
      expect(
        await db
          .select()
          .from(schema.whatsappEvents)
          .where(eq(schema.whatsappEvents.providerId, canceled)),
      ).toMatchObject([{ state: "held", recipientId: null }]);
      expect(
        await db
          .select()
          .from(schema.whatsappEvents)
          .where(eq(schema.whatsappEvents.providerId, resumed)),
      ).toMatchObject([{ state: "pending", recipientId: expect.any(String) }]);
    } else {
      expect(
        await db
          .select({ kind: inbox.kind })
          .from(inbox)
          .where(eq(inbox.workspaceId, workspace.id)),
      ).toEqual(
        expect.arrayContaining([
          { kind: "unsupported" },
          { kind: "review_choice" },
        ]),
      );
      expect(
        await db
          .select()
          .from(recipients)
          .where(eq(recipients.fixturePhone, phone)),
      ).toMatchObject([{ revokedAt: null }]);
    }
    await setBan(true, 3);
    await send("STOP");
    expect(await phoneSuppressions()).toMatchObject([{ phone }]);
  },
);
