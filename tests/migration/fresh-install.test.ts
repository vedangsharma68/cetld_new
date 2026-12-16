import {
  clerkWebhookRequest,
  clerkWebhookSecret,
} from "./clerk-webhook-fixture";
import { expectedAdmissionRevision } from "../../automation/whatsapp/admission-revision.mjs";
import {
  buildReminderTemplate,
  selectInvoiceReminderTemplate,
} from "../../automation/whatsapp/reminder-templates.mjs";
import sharp from "sharp";
import { extractInvoiceOffline } from "../../ai/extraction.mjs";
import {
  correctOfflineReview,
  offlineReviewDraft,
} from "../../ai/offline-invoice-review.mjs";
import { execFile, execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  recordFreshFixtureServiceConsent,
  registerFreshFixtureRecipients,
} from "../../scripts/migration/fresh-whatsapp-fixture";
import { expectedLegacyTables } from "../../scripts/migration/expected-legacy-tables";
import { readWipeCounts } from "../../scripts/migration/legacy-wipe-counts";
import { documentWithText } from "../fixtures/invoice-document.mjs";
import { createNativePostgresFixture } from "../fixtures/native-postgres.mjs";
import {
  GET as verifyWebhook,
  POST as postWebhook,
} from "@/app/api/whatsapp/route";
import * as appSchema from "@/server/db/schema";
import {
  clerkIdentitySync,
  clerkWebhookReceipts,
  customers,
  invoices,
  signupInvites,
  users,
  workspaces,
  workspaceMembers,
  whatsappAccounts,
  whatsappConsentGrants,
  whatsappReminderApprovals,
  whatsappWorkerControl,
  workspaceSettings,
  whatsappDeliveries,
  whatsappEvents,
  whatsappRecipients,
  whatsappSuppressions,
} from "@/server/db/schema";
import { createHostedWhatsAppWebhook } from "@/server/modules/hosted-whatsapp/webhook";
import { recordHostedDeliveryOutcome } from "@/server/modules/hosted-whatsapp/delivery";
import { hostedWorkerConfig } from "@/server/modules/hosted-whatsapp/config";
import { reserveHostedDelivery } from "@/server/modules/hosted-whatsapp/handoff";
import {
  sandboxPhoneNumberId,
  sandboxPing,
  sandboxReply,
  sandboxWabaId,
} from "@/server/modules/hosted-whatsapp/sandbox-config";
import { parseFixtureCorrection } from "@/server/modules/workers/review-controls";
import { preservePrintedMoney } from "@/server/modules/workers/printed-money";
import { openWorkerDatabase, type WorkerDb } from "@/server/modules/workers/db";
import { setFixtureDeliveryPaused } from "@/server/modules/workers/delivery-control";
import { readFixtureInvoiceFile } from "@/server/modules/workers/invoice-files";
import { runWorker } from "@/server/modules/workers/runtime";
import {
  consentEvidence,
  inbox,
  mediaFixtures,
  outbox,
  receipts,
  recipients,
  reminders,
  retainedQueue,
  reviewConfirmations,
  suppressions,
} from "@/server/modules/workers/schema";

const { clerkAuth, clerkBanUser, clerkGetUser } = vi.hoisted(() => ({
  clerkAuth: vi.fn(),
  clerkBanUser: vi.fn(),
  clerkGetUser: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", async (load) => ({
  ...(await load<typeof import("@clerk/nextjs/server")>()),
  auth: clerkAuth,
  clerkClient: async () => ({
    users: { banUser: clerkBanUser, getUser: clerkGetUser },
  }),
}));

vi.mock("@/server/db/client", () => ({
  get db() {
    return appDb;
  },
  get sql() {
    return appSql;
  },
}));

let pg: Awaited<ReturnType<typeof createNativePostgresFixture>> | undefined;
let worker: ReturnType<typeof openWorkerDatabase> | undefined;
let appSql: ReturnType<typeof postgres> | undefined;
let db: WorkerDb;
let appDb: PostgresJsDatabase<typeof appSchema>;

const account = {
  email: "new-owner@example.test",
  name: "First Run Owner",
  businessName: "First Run Business",
};
const ownerPhone = "+12025550141";
const customerPhone = "+12025550142";
const webhook = "http://localhost:3000/api/whatsapp";
const callbackSecret = "fresh-fixture-callback-signature-only";
const verifyToken = "fresh-fixture-provider-challenge-only";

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
  const base = `postgresql://postgres:local-fixture-only@127.0.0.1:${address.port}`;
  const admin = postgres(`${base}/postgres`);
  try {
    await admin`create database cetld_workers_test`;
  } finally {
    await admin.end();
  }
  const dsn = `${base}/cetld_workers_test`;
  for (const [name, value] of Object.entries({
    NEWAPP_WORKER_DATABASE_URL: dsn,
    APP_ENV: "test",
    DISPATCH_ENABLED: "false",
    NEWAPP_WORKER_INBOUND: "true",
    NEWAPP_WORKER_OUTBOUND: "true",
    NEWAPP_WORKER_REMINDERS: "true",
    NEWAPP_WORKER_SCHEDULER: "true",
    NEWAPP_WORKER_INVOICE_SAVE: "true",
    NEWAPP_WORKER_INVOICE_ACTIONS: "true",
    NEWAPP_WORKER_ACCOUNTING: "false",
    NEWAPP_WORKER_PRIVATE_BUCKET: "false",
    NEWAPP_WHATSAPP_APP_SECRET: callbackSecret,
    NEWAPP_WHATSAPP_VERIFY_TOKEN: verifyToken,
    NEWAPP_WHATSAPP_WABA_ID: "3141592653",
    NEWAPP_WHATSAPP_PHONE_NUMBER_ID: "2718281828",
  }))
    vi.stubEnv(name, value);
  worker = openWorkerDatabase(process.env);
  db = worker.db;
  await migrate(db, { migrationsFolder: "src/server/db/migrations" });
  await migrate(db, {
    migrationsFolder: "src/server/modules/workers/migrations",
    migrationsSchema: "worker_fixture_history",
  });
  // The app connection normally comes from its fixed pooler ports. Point the
  // app repositories at the same native database as the worker fixture.
  appSql = postgres(dsn, { prepare: false });
  appDb = drizzle(appSql, { schema: appSchema });
}, 45_000);

afterAll(async () => {
  try {
    await Promise.all([appSql?.end({ timeout: 2 }), worker?.close()]);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await pg?.stop();
  }
});

function signed(
  value: Record<string, unknown>,
  phoneNumberId = "2718281828",
  wabaId = "3141592653",
) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: "messages",
            value: { metadata: { phone_number_id: phoneNumberId }, ...value },
          },
        ],
      },
    ],
  });
  const digest = createHmac("sha256", callbackSecret)
    .update(body)
    .digest("hex");
  return new Request(webhook, {
    method: "POST",
    body,
    headers: { "x-hub-signature-256": `sha256=${digest}` },
  });
}

function textMessage(phone: string, body: string) {
  return {
    id: randomUUID(),
    from: phone.slice(1),
    type: "text",
    text: { body },
  };
}

it("boots a new owner and customer from empty migrations and rehearses signed intake, exact save, fake delivery, opt-out and rollback", async () => {
  const network = vi.fn(() => {
    throw new Error("Network disabled for fresh-install smoke");
  });
  vi.stubGlobal("fetch", network);
  expect(await db.select().from(users)).toEqual([]);
  expect(await db.select().from(workspaces)).toEqual([]);
  expect(await db.select().from(customers)).toEqual([]);
  expect(await db.select().from(invoices)).toEqual([]);
  expect(await db.select().from(retainedQueue)).toEqual([]);
  expect(await db.select().from(receipts)).toEqual([]);

  const { POST: clerkWebhook } = await import("@/app/api/webhooks/clerk/route");
  const { workspaceService } =
    await import("@/server/modules/workspaces/workspaces.service");
  const { customerService } =
    await import("@/server/modules/customers/customers.service");
  const { invoiceService } =
    await import("@/server/modules/invoices/invoices.service");
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
  const event = {
    type: "user.created",
    data: {
      id: "user_fresh_clerk_owner",
      first_name: account.name,
      primary_email_address_id: "email_fixture",
      email_addresses: [
        {
          id: "email_fixture",
          email_address: account.email,
          verification: { status: "verified" },
        },
      ],
      updated_at: Date.now(),
      banned: false,
      unsafe_metadata: { businessName: account.businessName, role: "admin" },
    },
  };
  expect(
    (await clerkWebhook(clerkWebhookRequest("msg_fresh_bad", event, false)))
      .status,
  ).toBe(400);
  expect(await db.select().from(users)).toEqual([]);
  const deliveries = await Promise.all(
    [1, 2].map(() =>
      clerkWebhook(clerkWebhookRequest("msg_fresh_clerk", event)),
    ),
  );
  expect(deliveries.map((response) => response.status)).toEqual([204, 204]);
  const owners = await db.select().from(users);
  expect(owners).toHaveLength(1);
  const owner = owners[0]!;
  expect(owner).toMatchObject({ email: account.email, role: "viewer" });
  const ownerId = owner.id;
  const workspacesForOwner = await workspaceService.listForUser(ownerId);
  expect(workspacesForOwner).toMatchObject([
    { name: account.businessName, role: "owner" },
  ]);
  const workspaceId = workspacesForOwner[0].id;
  const customer = await customerService.create(ownerId, {
    workspaceId,
    name: "First Run Customer",
    phone: customerPhone,
  });

  vi.stubEnv("NEWAPP_WHATSAPP_FIXTURE_WORKSPACE_ID", workspaceId);
  vi.stubEnv("NEWAPP_WHATSAPP_WEBHOOK", "false");
  const challenge = () =>
    new Request(
      `${webhook}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=67890`,
    );
  expect((await verifyWebhook(challenge())).status).toBe(404);
  vi.stubEnv("NEWAPP_WHATSAPP_WEBHOOK", "true");
  expect(await (await verifyWebhook(challenge())).text()).toBe("67890");
  const unsigned = signed({ messages: [textMessage(customerPhone, "ping")] });
  unsigned.headers.delete("x-hub-signature-256");
  expect((await postWebhook(unsigned)).status).toBe(403);

  const bind = {
    workspaceId,
    ownerId,
    ownerPhone,
    customerId: customer.id,
    customerPhone,
  };
  await expect(
    registerFreshFixtureRecipients(process.env, {
      ...bind,
      ownerId: randomUUID(),
    }),
  ).rejects.toThrow(/OWNER_UNVERIFIED/);
  await expect(
    registerFreshFixtureRecipients(process.env, {
      ...bind,
      customerPhone: "+12025550143",
    }),
  ).rejects.toThrow(/CUSTOMER_UNVERIFIED/);
  expect(await db.select().from(recipients)).toEqual([]);
  const bindings = await registerFreshFixtureRecipients(process.env, bind);
  expect(
    (
      await postWebhook(
        signed({ messages: [textMessage(customerPhone, "ping")] }, "0000"),
      )
    ).status,
  ).toBe(200);
  expect(await db.select().from(inbox)).toEqual([]);
  const consent = {
    workspaceId,
    customerRecipientId: bindings.customerRecipientId,
    customerPhone,
  };

  async function submit(message: Record<string, unknown>) {
    expect((await postWebhook(signed({ messages: [message] }))).status).toBe(
      200,
    );
  }
  async function processReply(
    message: Record<string, unknown>,
    recipientId: string,
  ) {
    const present = new Set(
      (await db.select({ id: inbox.id }).from(inbox)).map((row) => row.id),
    );
    await submit(message);
    await runWorker("inbound", process.env);
    const fresh = (
      await db.select().from(inbox).where(eq(inbox.recipientId, recipientId))
    ).filter((row) => !present.has(row.id));
    expect(fresh).toHaveLength(1);
    return fresh[0];
  }
  async function fakeSend(eventId: string) {
    expect(await runWorker("outbound", process.env)).toMatchObject({
      mode: "dry-run",
    });
    expect(
      await runWorker("outbound", process.env, { fakeSend: true }),
    ).toMatchObject({ sent: 1 });
    const [row] = await db.select().from(outbox).where(eq(outbox.key, eventId));
    expect(row.state).toBe("sent");
    return { id: row.id, wamid: `fixture-wamid.${row.id}` };
  }

  const file = documentWithText(
    [
      "Tax Invoice",
      "Invoice No.: FRESH-1001",
      "Invoice Date: 2025-11-01",
      "Due Date: 2025-11-15",
      "Bill To: First Run Customer",
      "Subtotal: INR 90071992547409.91",
      "IGST: INR 0.00",
      "Total: INR 90071992547409.91",
    ].join("\n"),
  );
  const sha256 = createHash("sha256").update(file).digest("hex");
  const mediaId = "fresh-first-invoice";
  await db.insert(mediaFixtures).values({
    workspaceId,
    recipientId: bindings.ownerRecipientId,
    mediaId,
    mimeType: "application/pdf",
    bytes: file,
    originalFileName: "fresh-original.pdf",
  });
  const uploaded = await processReply(
    {
      id: randomUUID(),
      from: ownerPhone.slice(1),
      type: "document",
      document: {
        id: mediaId,
        mime_type: "application/pdf",
        filename: "fresh-original.pdf",
      },
    },
    bindings.ownerRecipientId,
  );
  expect(uploaded.replyText).toMatch(/INR 90071992547409\.91/);
  await fakeSend(uploaded.id);
  const issued = await processReply(
    textMessage(ownerPhone, "Issued by me"),
    bindings.ownerRecipientId,
  );
  const reviewReceipt = await fakeSend(issued.id);
  const confirmButton = issued.replyButtons?.find(
    (button) => button.title === "Confirm",
  );
  expect(confirmButton).toBeDefined();
  const confirmation = {
    id: randomUUID(),
    from: ownerPhone.slice(1),
    type: "interactive",
    context: { id: reviewReceipt.wamid },
    interactive: {
      type: "list_reply",
      list_reply: { id: confirmButton!.id, title: "Confirm" },
    },
  };
  const saved = await processReply(confirmation, bindings.ownerRecipientId);
  expect(saved.replyText, saved.errorCode ?? "save reply").toBe(
    "Invoice saved in the test workspace.",
  );
  await fakeSend(saved.id);
  await submit(confirmation);
  await runWorker("inbound", process.env);
  expect(await db.select().from(reviewConfirmations)).toHaveLength(1);
  const [invoice] = await db.select().from(invoices);
  expect(await invoiceService.detail(ownerId, invoice.id)).toMatchObject({
    workspaceId,
    ownerId,
    customerId: customer.id,
    invoiceNumber: "FRESH-1001",
    amount: "90071992547409.91",
    amountPaid: "0.00",
    currency: "INR",
    financialStatus: "draft",
  });
  expect(invoice).toMatchObject({
    followupState: "paused",
    metadata: { tax: 0, subtotal: "90071992547409.91" },
  });
  expect(
    await readFixtureInvoiceFile(process.env, {
      workspaceId,
      invoiceId: invoice.id,
      userId: ownerId,
    }),
  ).toMatchObject({
    sha256,
    bytes: file,
    originalFileName: "fresh-original.pdf",
  });

  const status = () => textMessage(customerPhone, "invoice status FRESH-1001");
  const customerReply = (message: Record<string, unknown>) =>
    processReply(message, bindings.customerRecipientId);
  expect(await customerReply(status())).toMatchObject({
    errorCode: "CONSENT_UNVERIFIED",
    replyText: null,
  });
  await recordFreshFixtureServiceConsent(process.env, consent);
  expect(await db.select().from(consentEvidence)).toMatchObject([
    { categories: ["customer_service"] },
  ]);
  const draft = await customerReply(status());
  expect(draft.errorCode).toBe("INVOICE_REFERENCE_UNAVAILABLE");
  expect(draft.replyText).not.toMatch(/FRESH-1001|90071992547409\.91/);
  await fakeSend(draft.id);

  const { paymentService } =
    await import("@/server/modules/invoices/payments.service");
  await paymentService.record(ownerId, invoice.id, {
    settleRemaining: true,
    reference: null,
    idempotencyKey: randomUUID(),
  });
  const privateSettlement = await customerReply(status());
  expect(privateSettlement).toMatchObject({
    errorCode: "INVOICE_REFERENCE_UNAVAILABLE",
  });
  await fakeSend(privateSettlement.id);
  await expect(
    invoiceService.issue(randomUUID(), invoice.id),
  ).rejects.toMatchObject({ statusCode: 404 });
  vi.doMock("@/server/lib/auth", () => ({
    getSessionUser: async () => ({
      id: ownerId,
      email: owner!.email,
      role: "member",
    }),
  }));
  const { POST: issue } =
    await import("@/app/api/v1/invoices/[id]/issue/route");
  const issueRequest = () =>
    new Request(`http://localhost:3000/api/v1/invoices/${invoice.id}/issue`, {
      method: "POST",
      headers: { origin: "http://localhost:3000" },
    });
  const issueContext = { params: Promise.resolve({ id: invoice.id }) };
  const firstIssue = await issue(issueRequest(), issueContext);
  expect(firstIssue.status).toBe(200);
  const { data: published } = await firstIssue.json();
  expect(published).toMatchObject({
    issuedAt: expect.any(String),
    financialStatus: "paid",
  });
  expect(
    await (await issue(issueRequest(), issueContext)).json(),
  ).toMatchObject({ data: { issuedAt: published.issuedAt } });
  vi.doUnmock("@/server/lib/auth");
  const eligible = await customerReply(status());
  expect(eligible.replyText).toMatch(/INR 90071992547409\.91/);
  const customerReceipt = await fakeSend(eligible.id);
  const observed = signed({
    statuses: [
      {
        id: customerReceipt.wamid,
        status: "delivered",
        recipient_id: customerPhone.slice(1),
      },
    ],
  });
  expect((await postWebhook(observed)).status).toBe(200);
  await runWorker("inbound", process.env);
  expect(
    await db
      .select()
      .from(receipts)
      .where(eq(receipts.outboxId, customerReceipt.id)),
  ).toMatchObject([{ deliveryStatus: "delivered" }]);

  const queued = await customerReply(status());
  await setFixtureDeliveryPaused(process.env, true);
  expect(
    await runWorker("scheduler", process.env, { fakeSend: true }),
  ).toMatchObject({ status: "paused" });
  expect(
    await db.select().from(outbox).where(eq(outbox.key, queued.id)),
  ).toMatchObject([{ state: "queued" }]);
  await submit(textMessage(customerPhone, "STOP"));
  expect(
    await db
      .select()
      .from(suppressions)
      .where(eq(suppressions.phone, customerPhone)),
  ).toHaveLength(1);
  await expect(
    recordFreshFixtureServiceConsent(process.env, consent),
  ).rejects.toThrow(/CONSENT_CONTEXT_INVALID/);
  await setFixtureDeliveryPaused(process.env, false);
  await runWorker("scheduler", process.env, { fakeSend: true });
  const [blocked] = await db
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.key, queued.id),
        eq(outbox.recipientId, bindings.customerRecipientId),
      ),
    );
  expect(blocked).toMatchObject({
    state: "blocked",
    errorCode: "CONSENT_REVOKED",
  });
  const queuedOwner = await processReply(
    {
      id: randomUUID(),
      from: ownerPhone.slice(1),
      type: "document",
      document: { id: mediaId, mime_type: "application/pdf" },
    },
    bindings.ownerRecipientId,
  );
  expect(
    await db.select().from(outbox).where(eq(outbox.key, queuedOwner.id)),
  ).toMatchObject([{ state: "queued" }]);
  expect(
    (
      await clerkWebhook(
        clerkWebhookRequest("msg_fixture_owner_banned", {
          type: "user.updated",
          data: {
            ...event.data,
            banned: true,
            updated_at: event.data.updated_at + 1,
          },
        }),
      )
    ).status,
  ).toBe(204);
  await runWorker("outbound", process.env, { fakeSend: true });
  expect(
    await db.select().from(outbox).where(eq(outbox.key, queuedOwner.id)),
  ).toMatchObject([{ state: "blocked", errorCode: "BINDING_UNVERIFIED" }]);
  await submit(textMessage(ownerPhone, "STOP"));
  expect(
    await db
      .select()
      .from(suppressions)
      .where(eq(suppressions.phone, ownerPhone)),
  ).toHaveLength(1);
  expect(await db.select().from(reminders)).toEqual([]);
  expect(await db.select().from(retainedQueue)).toEqual([]);
  expect(await db.select().from(invoices)).toHaveLength(1);
  expect(network).not.toHaveBeenCalled();
}, 30_000);

it("upgrades populated 0029 identities and invitations, and retries a rolled-back Clerk delivery", async () => {
  const url = new URL(process.env.NEWAPP_WORKER_DATABASE_URL!);
  url.pathname = "/postgres";
  const admin = postgres(url.toString());
  try {
    await admin`create database cetld_clerk_upgrade`;
  } finally {
    await admin.end();
  }
  url.pathname = "/cetld_clerk_upgrade";
  const upgrade = postgres(url.toString(), {
    prepare: false,
    onnotice: () => {},
  });
  const previousDb = appDb;
  appDb = drizzle(upgrade, { schema: appSchema });
  try {
    const migrations = "src/server/db/migrations";
    const upgradeFile = "0030_clerk_identity.sql";
    const files = (await readdir(migrations))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const baseline = files.filter((file) => file < upgradeFile);
    expect(baseline.at(-1)).toMatch(/^0029_/);
    for (const file of baseline) await upgrade.file(join(migrations, file));

    const userId = randomUUID();
    const workspaceId = randomUUID();
    const email = "existing-0029@example.test";
    const foreignEmail = "other-0029@example.test";
    const digest = (code: string) =>
      createHash("sha256").update(code).digest("hex");
    const legacy = "1".repeat(64);
    await upgrade`
      insert into users (id, email, role, password_hash, session_version, email_verified_at)
      values (${userId}, ${email}, 'admin', 'retired-fixture-hash', 7, clock_timestamp()),
             (${randomUUID()}, ${foreignEmail}, 'member', null, 0, clock_timestamp())`;
    await upgrade`insert into profiles (user_id, full_name) values (${userId}, 'Existing Profile')`;
    await upgrade`insert into workspaces (id, owner_id, name) values (${workspaceId}, ${userId}, 'Existing Workspace')`;
    await upgrade`insert into workspace_members (workspace_id, user_id, role) values (${workspaceId}, ${userId}, 'owner')`;
    await upgrade`insert into signup_invites_v2 (email, code_hash, expires_at)
      values (${email}, ${digest(legacy)}, clock_timestamp() + interval '1 hour')`;

    for (const file of files.filter((file) => file >= upgradeFile))
      await upgrade.file(join(migrations, file));
    const { getSessionUser } = await import("@/server/lib/auth");
    const { acceptWorkspaceInvite } =
      await import("@/server/modules/auth/invite");
    const { POST: clerkWebhook } =
      await import("@/app/api/webhooks/clerk/route");
    const clerkId = "user_populated_upgrade";
    const readUser = async () =>
      (await appDb.select().from(users).where(eq(users.id, userId)))[0];
    const version = Date.now();
    const providerUser = (
      address: string,
      updatedAt: number,
      banned: boolean,
    ) => ({
      id: clerkId,
      externalId: userId,
      firstName: "Existing User",
      primaryEmailAddressId: "primary",
      emailAddresses: [
        {
          id: "primary",
          emailAddress: address,
          verification: { status: "verified" },
        },
      ],
      updatedAt,
      banned,
      locked: false,
      deprovisioned: false,
    });
    const deliver = (
      id: string,
      address: string,
      updatedAt: number,
      banned = false,
    ) =>
      clerkWebhook(
        clerkWebhookRequest(id, {
          type: "user.updated",
          data: {
            id: clerkId,
            external_id: userId,
            first_name: "Existing User",
            primary_email_address_id: "primary",
            email_addresses: [
              {
                id: "primary",
                email_address: address,
                verification: { status: "verified" },
              },
            ],
            updated_at: updatedAt,
            banned,
          },
        }),
      );

    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
    clerkAuth.mockResolvedValue({
      userId: clerkId,
      sessionId: "sess_populated_upgrade",
    });
    for (const [i, wrongEmail] of [
      foreignEmail,
      "unused-0029@example.test",
    ].entries()) {
      expect(
        (await deliver("msg_wrong_email_" + i, wrongEmail, version + i)).status,
      ).toBe(204);
      clerkGetUser.mockResolvedValue(
        providerUser(wrongEmail, version + i, false),
      );
      await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
      expect(await readUser()).toMatchObject({
        clerkUserId: null,
        email,
        role: "admin",
      });
    }
    expect(await appDb.select().from(users)).toHaveLength(2);
    expect(await appDb.select().from(workspaces)).toHaveLength(1);
    expect(
      (await deliver("msg_matching_email", email, version + 2)).status,
    ).toBe(204);
    clerkGetUser.mockResolvedValue(providerUser(email, version + 2, false));
    expect(await getSessionUser()).toEqual({
      id: userId,
      email,
      role: "admin",
    });
    expect(await appDb.select().from(appSchema.profiles)).toMatchObject([
      { userId, fullName: "Existing Profile" },
    ]);
    expect(await appDb.select().from(workspaceMembers)).toMatchObject([
      { userId, workspaceId, role: "owner" },
    ]);
    expect(
      await upgrade`select column_name from information_schema.columns
      where table_name = 'users' and column_name in ('password_hash', 'session_version')`,
    ).toEqual([]);

    const expired = "2".repeat(64);
    const revoked = "3".repeat(64);
    const active = "4".repeat(64);
    const inviteeId = randomUUID();
    await appDb.insert(users).values({
      id: inviteeId,
      email: "invitee-0029@example.test",
      emailVerifiedAt: new Date(),
    });
    await appDb.insert(signupInvites).values([
      { email, workspaceId, codeHash: digest(expired), expiresAt: new Date(0) },
      {
        email,
        workspaceId,
        codeHash: digest(revoked),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(),
      },
      {
        email: "invitee-0029@example.test",
        workspaceId,
        codeHash: digest(active),
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);
    for (const code of [legacy, expired, revoked])
      await expect(
        acceptWorkspaceInvite(userId, code, email),
      ).rejects.toMatchObject({
        statusCode: 404,
      });
    expect(await appDb.select().from(signupInvites)).toHaveLength(4);
    expect(
      (await appDb.select().from(signupInvites)).every(
        ({ consumedAt, consumedBy }) => !consumedAt && !consumedBy,
      ),
    ).toBe(true);
    expect(await appDb.select().from(workspaceMembers)).toHaveLength(1);
    await expect(
      acceptWorkspaceInvite(inviteeId, active, "new-address@example.test"),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(
      await acceptWorkspaceInvite(
        inviteeId,
        active,
        "invitee-0029@example.test",
      ),
    ).toEqual({
      workspaceId,
    });
    expect(
      await acceptWorkspaceInvite(
        inviteeId,
        active,
        "invitee-0029@example.test",
      ),
    ).toEqual({
      workspaceId,
    });
    expect(
      await appDb
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, inviteeId)),
    ).toMatchObject([{ workspaceId, role: "member" }]);

    const tiedVersion = version + 3;
    const banReceipt = "msg_upgrade_ban";
    await upgrade`alter table users add constraint fixture_reject_ban check (not clerk_banned)`;
    expect((await deliver(banReceipt, email, tiedVersion, true)).status).toBe(
      500,
    );
    expect(
      await appDb
        .select()
        .from(clerkWebhookReceipts)
        .where(eq(clerkWebhookReceipts.id, banReceipt)),
    ).toEqual([]);
    expect(await appDb.select().from(clerkIdentitySync)).toMatchObject([
      { updatedAtMs: version + 2 },
    ]);
    expect(await readUser()).toMatchObject({ clerkBanned: false });

    await upgrade`alter table users drop constraint fixture_reject_ban`;
    expect((await deliver(banReceipt, email, tiedVersion, true)).status).toBe(
      204,
    );
    expect(
      await appDb
        .select()
        .from(clerkWebhookReceipts)
        .where(eq(clerkWebhookReceipts.id, banReceipt)),
    ).toHaveLength(1);
    expect(await readUser()).toMatchObject({ clerkBanned: true });
    await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });

    const stale = "msg_upgrade_tied_unbanned";
    clerkGetUser.mockRejectedValueOnce(new Error("Clerk unavailable"));
    expect((await deliver(stale, email, tiedVersion)).status).toBe(500);
    expect(
      await appDb
        .select()
        .from(clerkWebhookReceipts)
        .where(eq(clerkWebhookReceipts.id, stale)),
    ).toEqual([]);
    expect(await readUser()).toMatchObject({ clerkBanned: true });

    clerkGetUser.mockResolvedValue(providerUser(email, tiedVersion, true));
    expect((await deliver(stale, email, tiedVersion)).status).toBe(204);
    expect(clerkGetUser).toHaveBeenLastCalledWith(clerkId);
    expect(await readUser()).toMatchObject({ clerkBanned: true });
    clerkGetUser.mockResolvedValue(providerUser(email, tiedVersion, false));
    expect(
      (await deliver("msg_upgrade_tied_real_unban", email, tiedVersion)).status,
    ).toBe(204);
    expect(await readUser()).toMatchObject({ clerkBanned: false });
  } finally {
    appDb = previousDb;
    clerkAuth.mockReset();
    clerkGetUser.mockReset();
    await upgrade.end();
  }
}, 30_000);

it.each([
  { banned: true, adminPending: false },
  { banned: false, adminPending: false },
  { banned: false, adminPending: true },
])(
  "keeps a failed signed Clerk ban retryable (resolved banned=$banned, admin pending=$adminPending)",
  async ({ banned, adminPending }) => {
    const { POST: clerkWebhook } =
      await import("@/app/api/webhooks/clerk/route");
    const { getSessionUser } = await import("@/server/lib/auth");
    const id = randomUUID();
    const clerkUserId = "user_" + id;
    const deliveryId = "msg_ban_" + id;
    const email = `${id}@example.test`;
    const version = Date.now();
    const [user] = await appDb
      .insert(users)
      .values({
        clerkUserId,
        email,
        emailVerifiedAt: new Date(),
        clerkBanPending: adminPending,
      })
      .returning();
    await appDb.insert(clerkIdentitySync).values({
      clerkUserId,
      updatedAtMs: version,
    });
    const deliver = () =>
      clerkWebhook(
        clerkWebhookRequest(deliveryId, {
          type: "user.updated",
          data: {
            id: clerkUserId,
            email_addresses: [],
            banned: true,
            updated_at: version,
          },
        }),
      );
    const readUser = () =>
      appDb.select().from(users).where(eq(users.id, user.id));
    const readReceipt = () =>
      appDb
        .select()
        .from(clerkWebhookReceipts)
        .where(eq(clerkWebhookReceipts.id, deliveryId));
    const expectBlocked = () =>
      expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });

    const providerUser = (banned: boolean) => ({
      id: clerkUserId,
      updatedAt: version,
      banned,
      locked: false,
      deprovisioned: false,
      primaryEmailAddressId: "primary",
      emailAddresses: [
        {
          id: "primary",
          emailAddress: email,
          verification: { status: "verified" },
        },
      ],
    });
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
    clerkAuth.mockResolvedValue({ userId: clerkUserId, sessionId: "sess_ban" });
    clerkGetUser.mockResolvedValue(providerUser(false));
    try {
      if (!adminPending)
        expect(await getSessionUser()).toMatchObject({ id: user.id });
      clerkGetUser.mockRejectedValueOnce(new Error("Clerk unavailable"));
      expect((await deliver()).status).toBe(500);
      expect(clerkGetUser).toHaveBeenCalledWith(clerkUserId);
      expect(await readUser()).toMatchObject([
        { clerkBanned: false, clerkBanPending: true },
      ]);
      expect(await readReceipt()).toEqual([]);
      await expectBlocked();

      clerkGetUser.mockResolvedValue(providerUser(banned));
      expect((await deliver()).status).toBe(204);
      expect(await readReceipt()).toHaveLength(1);
      expect(await readUser()).toMatchObject([
        { clerkBanned: banned, clerkBanPending: adminPending },
      ]);
      if (banned || adminPending) await expectBlocked();
      else expect(await getSessionUser()).toMatchObject({ id: user.id });
    } finally {
      clerkAuth.mockReset();
      clerkGetUser.mockReset();
    }
  },
);

it("keeps a failed Clerk webhook ban pending during an in-flight session refresh", async () => {
  const { POST: clerkWebhook } = await import("@/app/api/webhooks/clerk/route");
  const { getSessionUser } = await import("@/server/lib/auth");
  const id = randomUUID();
  const clerkUserId = "user_" + id;
  const deliveryId = "msg_racing_ban_" + id;
  const email = `${id}@example.test`;
  const version = Date.now();
  await appDb.insert(users).values({
    clerkUserId,
    email,
    emailVerifiedAt: new Date(),
  });
  await appDb.insert(clerkIdentitySync).values({
    clerkUserId,
    updatedAtMs: version,
  });

  const unavailable = new Error("Clerk unavailable");
  const webhookLookupStarted = Promise.withResolvers<void>();
  const finishWebhookLookup = Promise.withResolvers<void>();
  const refreshFetched = Promise.withResolvers<void>();
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", clerkWebhookSecret);
  clerkAuth.mockResolvedValue({
    userId: clerkUserId,
    sessionId: "sess_racing_ban",
  });
  clerkGetUser
    .mockImplementationOnce(async () => {
      webhookLookupStarted.resolve();
      await finishWebhookLookup.promise;
      throw unavailable;
    })
    .mockImplementationOnce(async () => {
      refreshFetched.resolve();
      return {
        id: clerkUserId,
        updatedAt: version,
        banned: false,
        locked: false,
        deprovisioned: false,
        primaryEmailAddressId: "primary",
        emailAddresses: [
          {
            id: "primary",
            emailAddress: email,
            verification: { status: "verified" },
          },
        ],
      };
    })
    .mockRejectedValueOnce(unavailable);
  try {
    const webhook = clerkWebhook(
      clerkWebhookRequest(deliveryId, {
        type: "user.updated",
        data: {
          id: clerkUserId,
          email_addresses: [],
          banned: true,
          updated_at: version,
        },
      }),
    );
    await webhookLookupStarted.promise;
    const refresh = getSessionUser({ refreshIdentity: true });
    await refreshFetched.promise;
    finishWebhookLookup.resolve();
    await Promise.all([
      expect(webhook).resolves.toMatchObject({ status: 500 }),
      expect(refresh).rejects.toThrow(unavailable),
    ]);
    expect(clerkGetUser).toHaveBeenCalledTimes(3);
    expect(
      await appDb
        .select()
        .from(users)
        .where(eq(users.clerkUserId, clerkUserId)),
    ).toMatchObject([
      {
        clerkBanned: false,
        clerkBanPending: true,
        clerkWebhookBanPending: true,
      },
    ]);
    await expect(getSessionUser()).rejects.toMatchObject({ statusCode: 403 });
  } finally {
    finishWebhookLookup.resolve();
    clerkAuth.mockReset();
    clerkGetUser.mockReset();
  }
});

it("previews the legacy wipe without changes and verifies only an empty, matching synthetic scope", async () => {
  const url = new URL(process.env.NEWAPP_WORKER_DATABASE_URL!);
  url.pathname = "/postgres";
  const admin = postgres(url.toString());
  try {
    await admin`create database cetld_legacy_wipe_test`;
  } finally {
    await admin.end();
  }
  url.pathname = "/cetld_legacy_wipe_test";
  const dsn = url.toString();
  const legacy = postgres(dsn);
  const evidenceDirectory = await mkdtemp(
    join(tmpdir(), "cetld-wipe-fixture-"),
  );
  const beforePath = join(evidenceDirectory, "before.json");
  const execute = promisify(execFile);
  const run = (...args: string[]) =>
    execute(
      process.execPath,
      ["--import", "tsx", "scripts/migration/plan-legacy-wipe.ts", ...args],
      {
        env: {
          ...process.env,
          CETLD_LEGACY_WIPE_DSN: dsn,
          CETLD_LEGACY_WIPE_PROJECT: "loopback",
        },
      },
    );
  try {
    for (const schema of ["app", "auth", "storage"])
      await legacy`create schema ${legacy(schema)}`;
    for (const name of expectedLegacyTables) {
      const [schema, table] = name.split(".");
      await legacy`create table ${legacy(schema)}.${legacy(table)} (id bigint primary key)`;
    }
    await legacy`create table auth.schema_migrations (version bigint primary key)`;
    await legacy`create table auth.sessions (id bigint primary key references auth.users(id))`;
    await legacy`create table storage.buckets (id text primary key, public boolean not null)`;
    await legacy`create table storage.objects (id bigint primary key, bucket_id text)`;
    await legacy`insert into auth.schema_migrations values (1)`;
    await legacy`insert into auth.users values (1)`;
    await legacy`insert into auth.sessions values (1)`;
    await legacy`insert into public.invoices values (9007199254740993)`;
    await legacy`insert into storage.buckets values ('invoice-files',false),('whatsapp-delivery-private',false)`;
    await legacy`insert into storage.objects values (1,'invoice-files')`;
    await expect(readWipeCounts(dsn, "different")).rejects.toThrow(
      /explicit legacy project/,
    );
    const before = (await run("before")).stdout;
    expect(before).not.toContain("9007199254740993");
    const capture = JSON.parse(before);
    expect(capture.counts.tables).toContainEqual({
      name: "public.invoices",
      count: "1",
      disposition: "clear",
    });
    expect(capture.counts.buckets).toContainEqual({
      name: "invoice-files",
      count: "1",
      public: false,
    });
    expect(capture.executionAuthorized).toBe(false);
    await writeFile(beforePath, before, { mode: 0o600 });
    await expect(run("after", beforePath)).rejects.toMatchObject({ code: 2 });

    // Simulated deletion in the disposable database only. The bundled command
    // never issues these statements or uses the Storage or Auth API.
    await legacy.begin(async (tx) => {
      await tx`delete from auth.sessions`;
      await tx`delete from auth.users`;
      await tx`delete from public.invoices`;
      await tx`delete from storage.objects`;
    });
    const after = JSON.parse((await run("after", beforePath)).stdout);
    expect(after.countsVerified).toBe(true);
    expect(after.tables).toEqual(
      expect.arrayContaining([
        {
          name: "public.invoices",
          before: "1",
          after: "0",
          disposition: "clear",
          verified: true,
        },
        {
          name: "auth.schema_migrations",
          before: "1",
          after: "1",
          disposition: "service-metadata",
          verified: true,
        },
      ]),
    );
    expect(after.buckets).toContainEqual({
      name: "invoice-files",
      before: "1",
      after: "0",
      verified: true,
    });

    await legacy`create table app.unreviewed (value text)`;
    await legacy`insert into storage.objects values (12,'uncatalogued')`;
    await expect(run("after", beforePath)).rejects.toMatchObject({
      code: 2,
      stdout: expect.stringContaining('"storageCountsDisagree": true'),
    });
    const attempted = await run("apply").catch((error) => error);
    expect(attempted).toMatchObject({ code: 1, stdout: "" });
    expect(
      await legacy`select count(*)::text from auth.schema_migrations`,
    ).toEqual([{ count: "1" }]);
  } finally {
    await legacy.end();
    await rm(evidenceDirectory, { recursive: true, force: true });
  }
}, 20_000);

it("holds printed decimals when the source cannot distinguish amounts", async () => {
  const number = Number("90071992547409.91");
  expect(number).toBe(Number("90071992547409.90"));
  const total = { value: number, confidence: 0.99 };
  expect(
    preservePrintedMoney({
      total,
      printedEvidence: {
        total:
          "Grand total: INR 90071992547409.91\nTotal: INR 90071992547409.90",
      },
    }),
  ).toMatchObject({ total: { value: null }, unresolvedFields: ["total"] });
  expect(preservePrintedMoney({ total })).toMatchObject({
    total: { value: null },
    unresolvedFields: ["total"],
  });
  const aggregate = "Sales Tax: INR 90071992547409.91";
  const components = "CGST: INR 45035996273704.95\nSGST: INR 45035996273704.96";
  expect(
    preservePrintedMoney({
      tax: total,
      printedEvidence: { tax: `${components}\n${aggregate}` },
    }),
  ).toMatchObject({ tax: { value: "90071992547409.91" } });
  expect(
    preservePrintedMoney({
      tax: total,
      printedEvidence: {
        tax: `${components}\n${aggregate.replace(/91$/, "90")}`,
      },
    }),
  ).toMatchObject({ tax: { value: null }, unresolvedFields: ["tax"] });
  expect(
    preservePrintedMoney({
      total: { value: 12, confidence: 0.99 },
      printedEvidence: { total: "Total: INR 1,2" },
    }),
  ).toMatchObject({ total: { value: null }, unresolvedFields: ["total"] });
  expect(
    preservePrintedMoney({
      lineItems: { value: [{ amount: number }] },
      tax: { value: 684.9, confidence: 0.99 },
      printedEvidence: { tax: "IGST: INR 684,90" },
    }),
  ).toMatchObject({ tax: { value: 684.9 }, unresolvedFields: ["lineItems"] });
  expect(parseFixtureCorrection("Set total to 90071992547409.91 INR")).toEqual({
    changes: { total: "90071992547409.91", currency: "INR" },
  });
  expect(
    parseFixtureCorrection("Set total to 90071992547409,91 INR"),
  ).toBeNull();
  const bytes = await documentWithText(
    [
      "Invoice No: EXACT-1001",
      "Invoice Date: 2025-11-01",
      "Bill To: Synthetic Review",
      "Total: INR 90071992547409.91",
      "Total: INR 90071992547409.90",
    ].join("\n"),
  );
  const extracted = await extractInvoiceOffline({
    bytes,
    mimeType: "application/pdf",
  });
  const draft = offlineReviewDraft(
    preservePrintedMoney(extracted),
    "exact-source",
    { exactMoney: true },
  );
  expect(draft).toMatchObject({
    stage: "incomplete",
    invoice: { total: null },
  });
  const extractGst = (label: string, component = "90.00") =>
    extractInvoiceOffline({
      bytes: documentWithText(
        [
          "Invoice No: GST-1200",
          "Invoice Date: 2026-01-01",
          "Bill To: Synthetic",
          "Currency: INR",
          "Subtotal: INR 1000.00",
          "CGST: INR 90.00",
          `SGST: INR ${component}`,
          `${label}: INR 180.00`,
          "Total: INR 1180.00",
        ].join("\n"),
      ),
      mimeType: "application/pdf",
    });
  for (const label of [
    "Sales Tax",
    "Total Tax",
    "GST Total",
    "Total GST Amount",
  ]) {
    const gst = await extractGst(label);
    expect(
      correctOfflineReview(
        offlineReviewDraft(preservePrintedMoney(gst), "gst-aggregate", {
          exactMoney: true,
        }),
        "Issued by me",
        { messageId: "synthetic-direction", parseCorrection: () => null },
      ),
    ).toMatchObject({ stage: "proposal", invoice: { tax: 180, total: 1180 } });
  }
  expect(
    preservePrintedMoney(await extractGst("Sales Tax", "90.01")),
  ).toMatchObject({
    tax: { value: null },
    unresolvedFields: expect.arrayContaining(["tax"]),
  });
});

it("keeps the printed SGST and grand total from separate columns on one PDF row", async () => {
  const extract = (sgst: string, delimiter: string) =>
    extractInvoiceOffline({
      bytes: documentWithText(
        [
          "Invoice No: GST-1200",
          "Invoice Date: 2026-01-01",
          "Bill To: Synthetic",
          "Currency: INR",
          "Subtotal: INR 1000.00",
          "CGST: INR 90.00",
          `SGST: INR ${sgst}${delimiter}Grand Total: INR 1180.00`,
          "Total Tax: INR 180.00",
        ].join("\n"),
      ),
      mimeType: "application/pdf",
    });
  for (const delimiter of [" | ", "   "]) {
    const extracted = await extract("90.00", delimiter);
    const draft = offlineReviewDraft(
      preservePrintedMoney(extracted),
      "gst-columns",
      {
        exactMoney: true,
      },
    );
    expect(
      correctOfflineReview(draft, "Issued by me", {
        messageId: "synthetic-direction",
        parseCorrection: () => null,
      }),
    ).toMatchObject({ stage: "proposal", invoice: { tax: 180, total: 1180 } });
  }
  expect(preservePrintedMoney(await extract("90.01", " | "))).toMatchObject({
    tax: { value: null },
    unresolvedFields: expect.arrayContaining(["tax"]),
  });
});

it("commits scoped hosted intake before acknowledging and holds unsafe deliveries", async () => {
  const network = vi.fn(() => {
    throw new Error("Network disabled");
  });
  vi.stubGlobal("fetch", network);
  const registeredAt = new Date(Date.now() - 30_000);
  const [owner] = await db
    .insert(users)
    .values({
      name: "Hosted Owner",
      email: "hosted-owner@example.test",
      emailVerifiedAt: registeredAt,
    })
    .returning();
  const [workspace] = await db
    .insert(workspaces)
    .values({
      ownerId: owner.id,
      name: "Hosted Workspace",
    })
    .returning();
  await db.insert(workspaceMembers).values({
    workspaceId: workspace.id,
    userId: owner.id,
    role: "owner",
  });
  const [customer] = await db
    .insert(customers)
    .values({
      workspaceId: workspace.id,
      name: "Hosted Customer",
      phone: customerPhone,
    })
    .returning();
  // This test drives delivery outcomes in the durable ledger. The fresh-install
  // test above exercises issuance through the owner-facing HTTP route.
  const makeInvoice = async (number: string) => {
    const id = randomUUID();
    const [invoice] = await db
      .insert(invoices)
      .values({
        id,
        invoiceNumber: number,
        ownerId: owner.id,
        workspaceId: workspace.id,
        customerId: customer.id,
        amount: "90071992547409.91",
        currency: "INR",
        status: "uploaded",
        uploadedAt: new Date(),
        fileSize: 10,
        mimeType: "application/pdf",
        filePath: `${owner.id}/${id}.pdf`,
        lifecycleRiskVerified: true,
      })
      .returning();
    return invoice!;
  };
  const invoice = await makeInvoice("HOSTED-1001");
  const untouched = await makeInvoice("HOSTED-1002");
  const deletable = await makeInvoice("HOSTED-1003");
  const { invoiceService } =
    await import("@/server/modules/invoices/invoices.service");
  const { lifecycleService } =
    await import("@/server/modules/invoices/lifecycle.service");
  await invoiceService.issue(owner.id, invoice.id);
  await invoiceService.issue(owner.id, untouched.id);
  await invoiceService.issue(owner.id, deletable.id);

  const [bound] = await db
    .insert(whatsappAccounts)
    .values({
      workspaceId: workspace.id,
      wabaId: "1618033988",
      phoneNumberId: "1414213562",
      intakeSince: new Date(Date.now() - 60_000),
      intakeEnabled: true,
    })
    .returning();
  await db.insert(whatsappRecipients).values({
    accountId: bound!.id,
    workspaceId: workspace.id,
    customerId: customer.id,
    phone: customerPhone,
    verifiedAt: registeredAt,
    serviceConsentedAt: registeredAt,
    verificationReference: "fresh-customer-verification",
  });
  const otherOwner = (
    await db
      .insert(users)
      .values({
        name: "Isolated Owner",
        email: "isolated-hosted@example.test",
        emailVerifiedAt: registeredAt,
      })
      .returning()
  )[0]!;
  const otherWorkspace = (
    await db
      .insert(workspaces)
      .values({
        ownerId: otherOwner.id,
        name: "Isolated Hosted",
      })
      .returning()
  )[0]!;
  const [other] = await db
    .insert(whatsappAccounts)
    .values({
      workspaceId: otherWorkspace.id,
      wabaId: bound!.wabaId,
      phoneNumberId: "1732050807",
      intakeSince: bound!.intakeSince,
      intakeEnabled: true,
    })
    .returning();

  for (const [key, value] of Object.entries({
    APP_ENV: "preview",
    WHATSAPP_WEBHOOK_ENABLED: "true",
    WHATSAPP_WORKER_ENABLED: "true",
    WHATSAPP_SERVICE_REPLIES_ENABLED: "true",
    NEXT_SUPABASE_PROJECT_REF: "synthetichosted12345",
    WHATSAPP_APP_SECRET: callbackSecret,
    WHATSAPP_VERIFY_TOKEN: verifyToken,
    CRON_SECRET: "fresh-fixture-hosted-worker-secret-only",
    DATABASE_URL:
      "postgresql://postgres.synthetichosted12345:fixture@aws-0-local.pooler.supabase.com:6543/postgres",
    SUPABASE_URL: "https://synthetichosted12345.supabase.co",
    DIRECT_URL:
      "postgresql://postgres:fixture@db.synthetichosted12345.supabase.co:5432/postgres",
    DISPATCH_ENABLED: "false",
  }))
    vi.stubEnv(key, value);

  const { POST: hostedTick } =
    await import("@/app/api/internal/hosted-whatsapp/route");
  const tickRequest = (secret?: string) =>
    new Request("http://localhost:3000/api/internal/hosted-whatsapp", {
      method: "POST",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    });
  const tick = async () => {
    const response = await hostedTick(tickRequest(process.env.CRON_SECRET));
    expect(response.status).toBe(200);
    return response.json();
  };
  const request = (
    value: Record<string, unknown>,
    phoneId = bound!.phoneNumberId,
  ) => signed(value, phoneId, bound!.wabaId);
  const timestamp = String(Math.floor(Date.now() / 1000) - 1);
  const query = (number = invoice.invoiceNumber, phone = customerPhone) => ({
    ...textMessage(phone, `invoice status ${number}`),
    timestamp,
  });
  const find = async (id: string) =>
    await db
      .select()
      .from(whatsappEvents)
      .where(eq(whatsappEvents.providerId, id));
  const jobFor = async (eventId: string) =>
    (
      await db
        .select()
        .from(whatsappDeliveries)
        .where(eq(whatsappDeliveries.sourceEventId, eventId))
    )[0];

  const challenge = new URL(webhook);
  challenge.search = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.challenge": "998877",
    "hub.verify_token": verifyToken,
  }).toString();
  expect(await (await verifyWebhook(new Request(challenge))).text()).toBe(
    "998877",
  );
  expect((await hostedTick(tickRequest("wrong"))).status).toBe(404);

  const beforeConsent = query();
  expect(
    (await postWebhook(request({ messages: [beforeConsent] }))).status,
  ).toBe(200);
  await tick();
  expect(await jobFor((await find(beforeConsent.id))[0]!.id)).toBeUndefined();
  const optIn = {
    ...textMessage(customerPhone, "START CETLD SERVICE"),
    timestamp: String(Number(timestamp) - 2),
  };
  expect((await postWebhook(request({ messages: [optIn] }))).status).toBe(200);
  expect((await find(optIn.id))[0]).toMatchObject({
    state: "applied",
    resultCode: "EXPLICIT_OPT_IN",
  });
  expect(await jobFor((await find(optIn.id))[0]!.id)).toBeUndefined();

  const oldStop = {
    ...textMessage(customerPhone, "STOP"),
    timestamp: String(Math.floor(bound!.intakeSince.valueOf() / 1000) - 1),
  };
  expect((await postWebhook(request({ messages: [oldStop] }))).status).toBe(
    200,
  );
  expect((await find(oldStop.id))[0]).toMatchObject({
    state: "held",
    resultCode: "INTAKE_HELD",
  });
  expect(
    await db
      .select()
      .from(whatsappSuppressions)
      .where(eq(whatsappSuppressions.accountId, bound!.id)),
  ).toEqual([]);

  await db.execute(sql`insert into invoices (workspace_id, owner_id, invoice_number, amount, currency)
    select ${otherWorkspace.id}, ${otherOwner.id}, 'OTHER-WORKSPACE-' || n, 1, 'INR'
    from generate_series(1, 1001) as n`);

  const incoming = query();
  const forged = request({ messages: [incoming] });
  forged.headers.set("x-hub-signature-256", "sha256=" + "0".repeat(64));
  expect((await postWebhook(forged)).status).toBe(403);
  expect(await find(incoming.id)).toEqual([]);

  const failAtCommit = createHostedWhatsAppWebhook(
    (run) =>
      appDb.transaction(async (tx) => {
        const result = await run(tx);
        await tx.execute(
          sql`create temp table callback_commit_gate (id int unique deferrable initially deferred)`,
        );
        await tx.execute(sql`insert into callback_commit_gate values (1), (1)`);
        return result;
      }),
    { appSecret: callbackSecret, verifyToken },
  );
  expect((await failAtCommit(request({ messages: [incoming] }))).status).toBe(
    503,
  );
  expect(await find(incoming.id)).toEqual([]);
  const retries = await Promise.all([
    postWebhook(request({ messages: [incoming] })),
    postWebhook(request({ messages: [incoming] })),
  ]);
  expect(retries.map((r) => r.status)).toEqual([200, 200]);
  const [event] = await find(incoming.id);
  expect(await find(incoming.id)).toHaveLength(1);
  expect(event).toMatchObject({
    workspaceId: workspace.id,
    accountId: bound!.id,
    state: "pending",
    providerTimestamp: new Date(Number(timestamp) * 1000),
  });
  expect(
    (
      await postWebhook(
        request({
          messages: [{ ...incoming, text: { body: "changed callback" } }],
        }),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await postWebhook(
        request(
          {
            messages: [incoming],
          },
          other!.phoneNumberId,
        ),
      )
    ).status,
  ).toBe(200);
  expect(
    (await find(incoming.id)).find((row) => row.accountId === other!.id),
  ).toMatchObject({
    workspaceId: otherWorkspace.id,
    state: "held",
    recipientId: null,
  });

  const held = [
    { ...query(), timestamp: undefined },
    { ...query(), timestamp: ` ${timestamp}` },
    { ...query(), timestamp: String(Number(timestamp) + 600) },
    { ...query(), timestamp: String(Number(timestamp) - 86400) },
    query(invoice.invoiceNumber, "+12025550147"),
  ];
  expect((await postWebhook(request({ messages: held }))).status).toBe(200);
  for (const message of held)
    expect((await find(message.id))[0]!.state).toBe("held");

  await tick();
  const queued = (await jobFor(event!.id))!;
  expect(queued).toMatchObject({
    workspaceId: workspace.id,
    invoiceId: invoice.id,
    state: "queued",
  });
  expect(JSON.parse(queued.frame).text.body).toContain("INR 90071992547409.91");
  const reserve = (id = queued.id) =>
    reserveHostedDelivery(
      appDb,
      hostedWorkerConfig(process.env)!,
      workspace.id,
      id,
    );
  const extraJob = async () => {
    const message = query();
    expect((await postWebhook(request({ messages: [message] }))).status).toBe(
      200,
    );
    await tick();
    return (await jobFor((await find(message.id))[0]!.id))!;
  };
  const tampered = await extraJob();
  await db
    .update(whatsappDeliveries)
    .set({ frame: tampered.frame + " " })
    .where(eq(whatsappDeliveries.id, tampered.id));
  expect(await reserve(tampered.id)).toBeNull();
  expect(await jobFor(tampered.sourceEventId!)).toMatchObject({
    state: "blocked",
    resultCode: "FRAME_DIGEST_CHANGED",
    attempts: 0,
  });
  await db
    .update(whatsappAccounts)
    .set({ intakeEnabled: false })
    .where(eq(whatsappAccounts.id, bound!.id));
  expect(await reserve()).toBeNull();
  await db
    .update(whatsappAccounts)
    .set({ intakeEnabled: true })
    .where(eq(whatsappAccounts.id, bound!.id));
  const stale = await extraJob();
  await db
    .update(invoices)
    .set({ amount: "90071992547409.90" })
    .where(eq(invoices.id, invoice.id));
  expect(await reserve(stale.id)).toBeNull();
  expect(await jobFor(stale.sourceEventId!)).toMatchObject({
    state: "blocked",
    resultCode: "INVOICE_FRAME_CHANGED",
    attempts: 0,
  });
  await db
    .update(invoices)
    .set({ amount: "90071992547409.91" })
    .where(eq(invoices.id, invoice.id));

  const proposal = await lifecycleService.act(owner.id, invoice.id, {
    action: "prepare",
    key: randomUUID(),
  });
  const current = async () => (await jobFor(event!.id))!;
  const outcome = (
    token: string,
    result: Parameters<typeof recordHostedDeliveryOutcome>[4],
  ) =>
    appDb.transaction((tx) =>
      recordHostedDeliveryOutcome(tx, workspace.id, queued.id, token, result),
    );
  await db
    .update(whatsappWorkerControl)
    .set({ servicePaused: true })
    .where(eq(whatsappWorkerControl.id, 1));
  expect(await reserve()).toBeNull();
  await db
    .update(whatsappWorkerControl)
    .set({ servicePaused: false, admissionRevision: "0".repeat(64) })
    .where(eq(whatsappWorkerControl.id, 1));
  expect(await reserve()).toBeNull();
  await db
    .update(whatsappWorkerControl)
    .set({ admissionRevision: expectedAdmissionRevision })
    .where(eq(whatsappWorkerControl.id, 1));
  const outdatedBinding = await extraJob();
  await db
    .update(customers)
    .set({ phone: "+12025550146" })
    .where(eq(customers.id, customer.id));
  expect(await reserve(outdatedBinding.id)).toBeNull();
  expect(await jobFor(outdatedBinding.sourceEventId!)).toMatchObject({
    state: "blocked",
  });
  await db
    .update(customers)
    .set({ phone: customerPhone })
    .where(eq(customers.id, customer.id));
  const reservations = (await Promise.all([reserve(), reserve()])).filter(
    Boolean,
  );
  expect(reservations).toHaveLength(1);
  const first = reservations[0]?.attemptToken;
  if (!first) throw new Error("Missing first synthetic handoff token");
  expect(await outcome(randomUUID(), { kind: "proven_unsent" })).toBe(false);
  expect(await outcome(first, { kind: "proven_unsent" })).toBe(true);
  expect((await current()).state).toBe("queued");
  expect((await current()).availableAt.getTime()).toBeGreaterThan(Date.now());
  expect(await reserve()).toBeNull();
  await db
    .update(whatsappDeliveries)
    .set({ availableAt: new Date(Date.now() - 1000) })
    .where(eq(whatsappDeliveries.id, queued.id));
  const second = (await reserve())?.attemptToken;
  if (!second) throw new Error("Missing second synthetic handoff token");
  expect(await outcome(second, { kind: "ambiguous" })).toBe(true);
  expect(await outcome(second, { kind: "proven_unsent" })).toBe(false);
  expect((await current()).state).toBe("ambiguous");
  const confirm = (proposalId: string, confirmation: string) =>
    lifecycleService.act(owner.id, invoice.id, {
      action: "confirm",
      proposalId,
      confirmation,
      key: randomUUID(),
    });
  await expect(confirm(proposal.id, "yes")).rejects.toMatchObject({
    code: "ACTION_PENDING",
  });

  const wamid = "wamid.hosted-synthetic-acceptance";
  const status = (status: string, phone = customerPhone) =>
    request({
      statuses: [{ id: wamid, recipient_id: phone.slice(1), status }],
    });
  expect((await postWebhook(status("delivered"))).status).toBe(200);
  await tick();
  expect((await current()).state).toBe("ambiguous");
  expect((await find(wamid))[0]!.state).toBe("held");
  expect(
    await outcome(second, { kind: "accepted", providerMessageId: wamid }),
  ).toBe(true);
  await tick();
  expect((await current()).state).toBe("delivered");
  expect((await postWebhook(status("delivered"))).status).toBe(200);
  expect((await postWebhook(status("failed"))).status).toBe(200);
  expect((await postWebhook(status("read", "+12025550147"))).status).toBe(200);
  await tick();
  expect((await current()).state).toBe("delivered");
  expect(await find(wamid)).toHaveLength(3);

  await expect(confirm(proposal.id, "yes")).rejects.toMatchObject({
    code: "ACTION_STALE",
  });
  await lifecycleService.act(owner.id, invoice.id, {
    action: "cancel",
    key: randomUUID(),
    proposalId: proposal.id,
  });
  const refreshed = await lifecycleService.act(owner.id, invoice.id, {
    action: "prepare",
    key: randomUUID(),
  });
  expect(refreshed.hadSentReminder).toBe(true);
  await expect(confirm(refreshed.id, "yes")).rejects.toMatchObject({
    code: "EXACT_CONFIRMATION_REQUIRED",
  });
  expect(
    await confirm(refreshed.id, `DELETE ${invoice.invoiceNumber}`),
  ).toMatchObject({ state: "deleted" });

  const deletableRequest = query(deletable.invoiceNumber);
  expect(
    (await postWebhook(request({ messages: [deletableRequest] }))).status,
  ).toBe(200);
  await tick();
  const deletableEvent = (await find(deletableRequest.id))[0]!;
  const deletableJob = (await jobFor(deletableEvent.id))!;
  expect(deletableJob.state).toBe("queued");
  const toDelete = await lifecycleService.act(owner.id, deletable.id, {
    action: "prepare",
    key: randomUUID(),
  });
  expect(
    await lifecycleService.act(owner.id, deletable.id, {
      action: "confirm",
      key: randomUUID(),
      proposalId: toDelete.id,
      confirmation: "yes",
    }),
  ).toMatchObject({ state: "deleted" });
  expect((await jobFor(deletableEvent.id))?.state).toBe("blocked");

  const pending = query(untouched.invoiceNumber);
  const inFlight = query(untouched.invoiceNumber);
  expect(
    (await postWebhook(request({ messages: [pending, inFlight] }))).status,
  ).toBe(200);
  await tick();
  const queuedEvent = (await find(pending.id))[0]!;
  const inFlightEvent = (await find(inFlight.id))[0]!;
  const trial = (await jobFor(inFlightEvent.id))!;
  const inFlightToken = randomUUID();
  await db
    .update(whatsappDeliveries)
    .set({ state: "handoff", attempts: 1, attemptToken: inFlightToken })
    .where(eq(whatsappDeliveries.id, trial.id));
  const stop = textMessage(customerPhone, "STOP");
  const batch = {
    messages: [
      { ...incoming, text: { body: "conflicting sibling" } },
      { type: "unsupported" },
      stop,
    ],
    statuses: "invalid sibling collection",
  };
  expect((await postWebhook(request(batch))).status).toBe(409);
  expect((await find(stop.id))[0]).toMatchObject({
    state: "applied",
    resultCode: "STOP_RECORDED",
  });
  expect((await jobFor(queuedEvent.id))?.state).toBe("blocked");
  expect((await postWebhook(request(batch))).status).toBe(409);
  expect(await find(stop.id)).toHaveLength(1);
  expect(await reserve((await jobFor(queuedEvent.id))!.id)).toBeNull();
  expect(await db.select().from(whatsappSuppressions)).toMatchObject([
    { accountId: bound!.id, phone: customerPhone },
  ]);
  expect(
    await appDb.transaction((tx) =>
      recordHostedDeliveryOutcome(tx, workspace.id, trial.id, inFlightToken, {
        kind: "proven_unsent",
      }),
    ),
  ).toBe(true);
  expect((await jobFor(inFlightEvent.id))?.state).toBe("blocked");
  const blocked = query(untouched.invoiceNumber);
  expect((await postWebhook(request({ messages: [blocked] }))).status).toBe(
    200,
  );
  expect((await find(blocked.id))[0]!.state).toBe("held");
  await tick();
  expect(await jobFor((await find(blocked.id))[0]!.id)).toBeUndefined();

  const overflowStop = textMessage(customerPhone, "STOP");
  const filler = query(invoice.invoiceNumber, "+12025550147");
  const overflow = { messages: [...Array(100).fill(filler), overflowStop] };
  let chunks = 0;
  const failFirstChunk = createHostedWhatsAppWebhook(
    (run) =>
      appDb.transaction(async (tx) => {
        const result = await run(tx);
        if (++chunks === 1) throw new Error("Synthetic chunk rollback");
        return result;
      }),
    { appSecret: callbackSecret, verifyToken },
  );
  expect((await failFirstChunk(request(overflow))).status).toBe(503);
  expect(chunks).toBe(2);
  expect(await find(filler.id)).toEqual([]);
  expect((await find(overflowStop.id))[0]).toMatchObject({
    state: "applied",
    resultCode: "STOP_RECORDED",
  });
  expect((await postWebhook(request(overflow))).status).toBe(200);
  expect(await find(overflowStop.id)).toHaveLength(1);
  expect(await find(filler.id)).toHaveLength(1);
  expect(network).not.toHaveBeenCalled();
}, 25_000);

it("runs the hosted media, owner review, and reminder lanes with fresh signed grants and pause fences", async () => {
  for (const [name, value] of Object.entries({
    APP_ENV: "preview",
    DISPATCH_ENABLED: "false",
    NEXT_SUPABASE_PROJECT_REF: "synthetichosted12345",
    DATABASE_URL:
      "postgresql://postgres.synthetichosted12345:fixture@aws-0-local.pooler.supabase.com:6543/postgres",
    DIRECT_URL:
      "postgresql://postgres:fixture@db.synthetichosted12345.supabase.co:5432/postgres",
    SUPABASE_URL: "https://synthetichosted12345.supabase.co",
    WHATSAPP_APP_SECRET: callbackSecret,
    WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_WEBHOOK_ENABLED: "true",
    WHATSAPP_WORKER_ENABLED: "true",
    WHATSAPP_SERVICE_REPLIES_ENABLED: "false",
    WHATSAPP_OWNER_REVIEW_ENABLED: "false",
    WHATSAPP_MEDIA_INTAKE_ENABLED: "false",
    WHATSAPP_REMINDERS_ENABLED: "false",
    WHATSAPP_ACCESS_TOKEN: "synthetic-media-token",
    WHATSAPP_GRAPH_API_VERSION: "v23.0",
    CRON_SECRET: "fresh-fixture-hosted-worker-secret-only",
  }))
    vi.stubEnv(name, value);
  const prefix = "http://localhost:3000/api/internal/hosted-whatsapp";
  const { POST: hostedTick } =
    await import("@/app/api/internal/hosted-whatsapp/route");
  const { GET: health } =
    await import("@/app/api/internal/hosted-whatsapp/health/route");
  const headers = { authorization: `Bearer ${process.env.CRON_SECRET}` };
  const run = async () => {
    const reply = await hostedTick(
      new Request(prefix, { method: "POST", headers }),
    );
    expect(reply.status).toBe(200);
    return reply.json();
  };
  const readHealth = () => health(new Request(prefix + "/health", { headers }));
  const pause = (values: Partial<typeof whatsappWorkerControl.$inferInsert>) =>
    db
      .update(whatsappWorkerControl)
      .set(values)
      .where(eq(whatsappWorkerControl.id, 1));
  expect((await health(new Request(prefix + "/health"))).status).toBe(404);

  const past = new Date(Date.now() - 60_000);
  const [owner] = await db
    .insert(users)
    .values({
      name: "Worker Owner",
      email: "worker-owner@example.test",
      clerkUserId: "user_hosted_whatsapp_owner",
      emailVerifiedAt: past,
    })
    .returning();
  const [space] = await db
    .insert(workspaces)
    .values({ ownerId: owner.id, name: "Worker Space" })
    .returning();
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: space.id, userId: owner.id, role: "owner" });
  await db
    .insert(workspaceSettings)
    .values({ workspaceId: space.id, businessName: "Worker Space" });
  const person = "+12025550171",
    client = "+12025550172";
  const [customer] = await db
    .insert(customers)
    .values({ workspaceId: space.id, name: "Synthetic Buyer", phone: client })
    .returning();
  const [binding] = await db
    .insert(whatsappAccounts)
    .values({
      workspaceId: space.id,
      wabaId: "888001122",
      phoneNumberId: "888001133",
      intakeSince: past,
      intakeEnabled: true,
    })
    .returning();
  const [, customerRecipient] = await db
    .insert(whatsappRecipients)
    .values([
      {
        accountId: binding.id,
        workspaceId: space.id,
        phone: person,
        ownerId: owner.id,
        verifiedAt: past,
        verificationReference: "synthetic verified owner",
        serviceConsentedAt: past,
      },
      {
        accountId: binding.id,
        workspaceId: space.id,
        phone: client,
        customerId: customer.id,
        verifiedAt: past,
        verificationReference: "synthetic verified customer",
        reminderConsentedAt: past,
        serviceConsentedAt: past,
      },
    ])
    .returning();
  const start = Math.floor(Date.now() / 1000) - 20;
  const time = (offset: number) => String(start + offset);
  const post = async (...messages: Record<string, unknown>[]) => {
    expect(
      (
        await postWebhook(
          signed({ messages }, binding.phoneNumberId, binding.wabaId),
        )
      ).status,
    ).toBe(200);
  };
  const event = async (id: string) =>
    (
      await db
        .select()
        .from(whatsappEvents)
        .where(
          and(
            eq(whatsappEvents.accountId, binding.id),
            eq(whatsappEvents.providerId, id),
          ),
        )
    )[0]!;
  const job = async (id: string) =>
    (
      await db
        .select()
        .from(whatsappDeliveries)
        .where(eq(whatsappDeliveries.sourceEventId, (await event(id)).id))
    )[0];
  const text = (
    phone: string,
    body: string,
    offset: number,
    quote?: string,
  ) => ({
    ...textMessage(phone, body),
    timestamp: quote ? String(Math.floor(Date.now() / 1000)) : time(offset),
    ...(quote ? { context: { id: quote } } : {}),
  });

  const lines = [
    "Invoice No: WORKER-OCR-501",
    "Bill To: Synthetic Buyer",
    "Invoice Date: 2025-11-01",
    "Due Date: 2025-11-15",
    "Subtotal: INR 3805.00",
    "IGST: INR 684,90",
    "Total: INR 4489.90",
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="800"><rect width="100%" height="100%" fill="white"/><g fill="black" font-family="sans-serif" font-size="42">${lines.map((line, i) => `<text x="70" y="${90 + i * 100}">${line}</text>`).join("")}</g></svg>`;
  const bytes = await sharp(Buffer.from(svg)).png().toBuffer();
  const sha = createHash("sha256").update(bytes).digest("base64");
  const mediaId = "880045501";
  const photo = (offset: number) => ({
    id: randomUUID(),
    from: person.slice(1),
    timestamp: time(offset),
    type: "image",
    image: { id: mediaId, mime_type: "image/png", sha256: sha },
  });
  let upstream = "https://lookaside.fbsbx.com/fixture";
  const graph = vi.fn(
    async (input: URL | string | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(init).toMatchObject({
        method: "GET",
        redirect: "error",
        headers: { authorization: "Bearer synthetic-media-token" },
      });
      if (url.hostname === "graph.facebook.com") {
        expect(url.pathname).toBe(`/v23.0/${mediaId}`);
        expect(url.searchParams.get("phone_number_id")).toBe(
          binding.phoneNumberId,
        );
        return Response.json({
          url: upstream,
          id: mediaId,
          sha256: sha,
          mime_type: "image/png",
          file_size: bytes.length,
        });
      }
      expect(url.href).toBe("https://lookaside.fbsbx.com/fixture");
      return new Response(Uint8Array.from(bytes), {
        headers: { "content-type": "image/png" },
      });
    },
  );
  vi.stubGlobal("fetch", graph);
  vi.stubEnv("WHATSAPP_MEDIA_INTAKE_ENABLED", "true");
  const premature = photo(0);
  await post(premature);
  await run();
  expect((await event(premature.id)).state).toBe("held");
  expect(graph).not.toHaveBeenCalled();

  const preCutoff = {
    ...text(person, "START CETLD SERVICE", 0),
    timestamp: String(start - 300),
  };
  const unrelated = text("+12025550179", "START CETLD SERVICE", 1);
  const optIn = text(person, "START CETLD SERVICE", 1);
  await post(preCutoff, unrelated, optIn);
  expect((await event(preCutoff.id)).state).toBe("held");
  expect((await event(unrelated.id)).state).toBe("held");
  expect((await event(optIn.id)).resultCode).toBe("EXPLICIT_OPT_IN");

  const reviewPhoto = photo(2);
  vi.stubEnv("WHATSAPP_MEDIA_INTAKE_ENABLED", "false");
  await post(reviewPhoto);
  await run();
  expect((await event(reviewPhoto.id)).state).toBe("pending");
  vi.stubEnv("WHATSAPP_MEDIA_INTAKE_ENABLED", "true");
  await pause({ mediaPaused: true });
  await run();
  expect(graph).not.toHaveBeenCalled();
  await pause({ mediaPaused: false, admissionRevision: "0".repeat(64) });
  expect((await readHealth()).status).toBe(503);
  expect(
    (await hostedTick(new Request(prefix, { method: "POST", headers }))).status,
  ).toBe(503);
  expect(graph).not.toHaveBeenCalled();
  await pause({
    admissionRevision: expectedAdmissionRevision,
    workerPaused: true,
  });
  expect(await run()).toMatchObject({ paused: true });
  expect(graph).not.toHaveBeenCalled();
  await pause({ workerPaused: false });
  await db
    .update(whatsappEvents)
    .set({ attempts: 3 })
    .where(eq(whatsappEvents.id, (await event(reviewPhoto.id)).id));
  const aborted = vi.fn();
  graph.mockImplementationOnce(async (_url, init) => {
    return new Promise<Response>((_, reject) => {
      const signal = init!.signal!;
      signal.addEventListener(
        "abort",
        () => {
          aborted();
          reject(signal.reason);
        },
        { once: true },
      );
    });
  });
  const inFlightMedia = run();
  await vi.waitFor(() => expect(graph).toHaveBeenCalledTimes(1));
  await pause({ mediaPaused: true });
  expect(await inFlightMedia).toMatchObject({ deferred: 1, held: 0 });
  expect(aborted).toHaveBeenCalledOnce();
  expect(await event(reviewPhoto.id)).toMatchObject({
    state: "pending",
    attempts: 3,
    leaseToken: null,
    resultCode: "LANE_PAUSED",
  });
  graph.mockClear();
  await pause({ mediaPaused: false });
  await db
    .update(whatsappEvents)
    .set({
      state: "processing",
      attempts: 1,
      leaseToken: randomUUID(),
      leaseUntil: past,
    })
    .where(eq(whatsappEvents.id, (await event(reviewPhoto.id)).id));
  expect(await run()).toMatchObject({ inboundRecovered: 1 });
  expect(graph).toHaveBeenCalledTimes(2);
  expect(await event(reviewPhoto.id)).toMatchObject({
    state: "pending",
    resultCode: "OWNER_REPLY_PENDING",
    ownerReview: {
      draft: {
        invoice: {
          invoiceNumber: "WORKER-OCR-501",
          total: 4489.9,
          tax: 684.9,
          currency: "INR",
        },
      },
    },
  });
  expect(await job(reviewPhoto.id)).toBeUndefined();

  vi.stubEnv("WHATSAPP_OWNER_REVIEW_ENABLED", "true");
  await pause({ ownerPaused: true });
  await run();
  expect(await job(reviewPhoto.id)).toBeUndefined();
  await pause({ ownerPaused: false, mediaPaused: true });
  await run();
  expect(await job(reviewPhoto.id)).toMatchObject({
    state: "queued",
    consentEventId: (await event(optIn.id)).id,
  });
  expect(graph).toHaveBeenCalledTimes(2);

  const accept = async (id: string, wamid: string) => {
    const delivery = (await job(id))!;
    const reservation = await reserveHostedDelivery(
      appDb,
      hostedWorkerConfig(process.env)!,
      space.id,
      delivery.id,
    );
    expect(reservation).toMatchObject({ state: "handoff" });
    const attempt = reservation!.attemptToken!;
    expect(
      await appDb.transaction((tx) =>
        recordHostedDeliveryOutcome(tx, space.id, delivery.id, attempt, {
          kind: "accepted",
          providerMessageId: wamid,
        }),
      ),
    ).toBe(true);
  };
  await accept(reviewPhoto.id, "wamid.synthetic-owner-review");
  const unquotedDirection = {
    ...text(person, "Issued by me", 3),
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  await post(unquotedDirection);
  await run();
  expect((await event(unquotedDirection.id)).state).toBe("held");
  expect(await job(unquotedDirection.id)).toBeUndefined();
  const direction = text(
    person,
    "Issued by me",
    3,
    "wamid.synthetic-owner-review",
  );
  await post(direction);
  await run();
  expect((await event(direction.id)).ownerReview?.draft.stage).toBe("proposal");
  await accept(direction.id, "wamid.synthetic-owner-direction");
  const unquoted = {
    ...text(person, "Set total to 4490.00 INR", 4),
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const staleQuote = text(
    person,
    "Set total to 4490.00 INR",
    4,
    "wamid.synthetic-owner-review",
  );
  const delayed = {
    ...text(
      person,
      "Set total to 4490.00 INR",
      4,
      "wamid.synthetic-owner-direction",
    ),
    timestamp: time(4),
  };
  await post(unquoted, staleQuote, delayed);
  await run();
  expect((await event(unquoted.id)).state).toBe("held");
  expect((await event(staleQuote.id)).state).toBe("held");
  expect((await event(delayed.id)).state).toBe("held");
  expect(await job(unquoted.id)).toBeUndefined();
  expect(await job(staleQuote.id)).toBeUndefined();
  expect(await job(delayed.id)).toBeUndefined();
  const [editDate] = JSON.parse(
    (await job(direction.id))!.frame,
  ).interactive.action.sections[0].rows.filter(
    ({ title }: { title: string }) => title === "Edit date",
  );
  const edit = {
    id: randomUUID(),
    from: person.slice(1),
    timestamp: String(Math.floor(Date.now() / 1000)),
    type: "interactive",
    context: { id: "wamid.synthetic-owner-direction" },
    interactive: { type: "list_reply", list_reply: editDate },
  };
  await post(edit);
  await run();
  expect((await job(edit.id))?.frame).toContain(
    "Quote this message when replying by text.",
  );
  await accept(edit.id, "wamid.synthetic-owner-edit");
  const correction = text(
    person,
    "Set invoice date to 2025-11-02",
    4,
    "wamid.synthetic-owner-edit",
  );
  await post(correction);
  await run();
  expect(
    (await event(correction.id)).ownerReview?.draft.invoice.invoiceDate,
  ).toBe("2025-11-02");
  await accept(correction.id, "wamid.synthetic-owner-correction");
  const confirmed = text(
    person,
    "confirm",
    5,
    "wamid.synthetic-owner-correction",
  );
  await post(confirmed);
  await run();
  expect((await event(confirmed.id)).ownerReview).toMatchObject({
    confirmed: true,
    draft: { exactMoney: true },
  });
  await db
    .update(whatsappEvents)
    .set({ reviewExpiresAt: past })
    .where(eq(whatsappEvents.id, (await event(confirmed.id)).id));
  expect(
    await reserveHostedDelivery(
      appDb,
      hostedWorkerConfig(process.env)!,
      space.id,
      (await job(confirmed.id))!.id,
    ),
  ).toBeNull();
  expect(await job(confirmed.id)).toMatchObject({
    state: "blocked",
    resultCode: "OWNER_REVIEW_EXPIRED",
    attempts: 0,
  });
  const replacement = photo(6);
  await post(replacement);
  await run();
  expect((await event(replacement.id)).state).toBe("pending");
  upstream = "https://unexpected.invalid/webhook";
  await pause({ mediaPaused: false });
  await run();
  expect((await event(replacement.id)).state).toBe("held");
  expect(graph).toHaveBeenCalledTimes(3);

  const fallbackPhoto = photo(7);
  await post(fallbackPhoto);
  const shortReview = (await event(confirmed.id)).ownerReview!;
  await db
    .update(whatsappEvents)
    .set({
      ownerReview: {
        ...shortReview,
        draft: {
          ...shortReview.draft,
          invoice: {
            ...shortReview.draft.invoice,
            lineItems: Array.from({ length: 25 }, () => ({
              description:
                "Synthetic service with a long description for this invoice",
            })),
          },
        },
        confirmed: false,
      },
      reviewExpiresAt: new Date(Date.now() + 600_000),
    })
    .where(eq(whatsappEvents.id, (await event(fallbackPhoto.id)).id));
  await run();
  expect(JSON.parse((await job(fallbackPhoto.id))!.frame)).toMatchObject({
    type: "text",
    text: {
      body: expect.stringContaining(
        "Quote this message when replying by text.",
      ),
    },
  });
  await accept(fallbackPhoto.id, "wamid.synthetic-owner-fallback");

  const approve = async (number: string, invalid = false) => {
    const [clock] = await db.execute<{ now: Date | string }>(
      sql`select clock_timestamp() as now`,
    );
    const scheduledFor = new Date(clock.now);
    const approvedAt = scheduledFor;
    const [invoice] = await db
      .insert(invoices)
      .values({
        workspaceId: space.id,
        ownerId: owner.id,
        customerId: customer.id,
        invoiceNumber: number,
        amount: "90071992547409.91",
        currency: "INR",
        financialStatus: "sent",
        issuedAt: past,
        nextFollowUpAt: scheduledFor,
        followupState: "scheduled",
        dueDate: "2025-11-15",
        lifecycleRiskVerified: true,
        metadata: { invoice_direction: "receivable" },
      })
      .returning();
    const catalog = selectInvoiceReminderTemplate()!;
    const parameters = [
      customer.name,
      "Worker Space",
      number,
      "INR 90071992547409.91",
      "2025-11-15",
    ];
    const [approval] = await db
      .insert(whatsappReminderApprovals)
      .values({
        accountId: binding.id,
        workspaceId: space.id,
        recipientId: customerRecipient.id,
        invoiceId: invoice.id,
        ownerId: owner.id,
        approvalReference: "synthetic frozen Utility approval",
        phone: client,
        invoiceRevision: invoice.revision,
        automationVersion: String(invoice.automationVersion),
        scheduledFor,
        approvedAt,
        catalogRevision: catalog.revision,
        parameters,
        body: invalid
          ? "Synthetic unrenderable approval"
          : buildReminderTemplate(catalog, parameters).body,
      })
      .returning();
    return approval;
  };
  const readApproval = async (id: string) =>
    (
      await db
        .select()
        .from(whatsappReminderApprovals)
        .where(eq(whatsappReminderApprovals.id, id))
    )[0];
  const serviceGrant = text(client, "START CETLD SERVICE", 7);
  await post(serviceGrant);
  const denied = await approve("REMINDER-DENIED-501");
  await run();
  expect((await readApproval(denied.id)).state).toBe("approved");
  vi.stubEnv("WHATSAPP_REMINDERS_ENABLED", "true");
  await pause({ remindersPaused: true });
  await run();
  expect((await readApproval(denied.id)).state).toBe("approved");
  await pause({ remindersPaused: false });
  await run();
  expect((await readApproval(denied.id)).state).toBe("blocked");

  const grant = text(client, "START CETLD REMINDERS", 8);
  await post(grant);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const invalid = await approve("REMINDER-{INVALID}-500", true);
  const approval = await approve("REMINDER-EXACT-502");
  const statusRequest = text(client, "invoice status REMINDER-EXACT-502", 9);
  await post(statusRequest);
  expect(await run()).toMatchObject({ remindersQueued: 0 });
  expect((await readApproval(invalid.id)).state).toBe("blocked");
  expect((await event(statusRequest.id)).state).toBe("pending");
  expect(await run()).toMatchObject({ remindersQueued: 1 });
  expect((await event(statusRequest.id)).state).toBe("pending");
  vi.stubEnv("WHATSAPP_SERVICE_REPLIES_ENABLED", "true");
  await pause({ remindersPaused: true });
  const reminderReport = text(client, "I paid", 10, "wamid.synthetic-pause");
  await post(reminderReport);
  await run();
  expect((await event(statusRequest.id)).state).toBe("applied");
  expect((await event(reminderReport.id)).state).toBe("pending");
  await pause({ remindersPaused: false });
  expect(await run()).toMatchObject({ remindersQueued: 0 });
  const [reminder] = await db
    .select()
    .from(whatsappDeliveries)
    .where(eq(whatsappDeliveries.reminderApprovalId, approval.id));
  expect(reminder).toMatchObject({
    state: "queued",
    consentEventId: (await event(grant.id)).id,
  });
  expect(reminder.frame).toContain("INR 90071992547409.91");
  const serviceGrantId = (await event(serviceGrant.id)).id;
  await expect(
    db
      .update(whatsappDeliveries)
      .set({ consentEventId: serviceGrantId })
      .where(eq(whatsappDeliveries.id, reminder.id)),
  ).rejects.toMatchObject({ cause: { code: "23503" } });
  await pause({ remindersPaused: true });
  const reserveReminder = () =>
    reserveHostedDelivery(
      appDb,
      hostedWorkerConfig(process.env)!,
      space.id,
      reminder.id,
    );
  expect(await reserveReminder()).toBeNull();
  await pause({ remindersPaused: false });
  expect(await reserveReminder()).toMatchObject({
    state: "handoff",
    consentCategory: "reminder",
  });
  await db
    .update(whatsappDeliveries)
    .set({ leaseUntil: past })
    .where(eq(whatsappDeliveries.id, reminder.id));
  expect(await run()).toMatchObject({ quarantined: 1 });
  expect(
    (
      await db
        .select()
        .from(whatsappDeliveries)
        .where(eq(whatsappDeliveries.id, reminder.id))
    )[0].state,
  ).toBe("ambiguous");

  expect(await (await readHealth()).json()).toMatchObject({
    dispatch: false,
    revisionOk: true,
    worker: true,
    owner: true,
    media: true,
    reminders: true,
  });
  const grants = await db
    .select()
    .from(whatsappConsentGrants)
    .where(eq(whatsappConsentGrants.accountId, binding.id));
  expect(grants.map(({ category }) => category).sort()).toEqual([
    "reminder",
    "service",
    "service",
  ]);
  expect(graph).toHaveBeenCalledTimes(3);

  const webPause = await approve("REMINDER-WEB-PAUSE");
  expect(await run()).toMatchObject({ remindersQueued: 1 });
  const [webPauseJob] = await db
    .select()
    .from(whatsappDeliveries)
    .where(eq(whatsappDeliveries.reminderApprovalId, webPause.id));
  const activeReminder = await reserveHostedDelivery(
    appDb,
    hostedWorkerConfig(process.env)!,
    space.id,
    webPauseJob.id,
  );
  expect(activeReminder).toMatchObject({ state: "handoff" });
  const { pauseInvoiceReminders } =
    await import("@/server/modules/invoices/reminder-pause.service");
  expect(await pauseInvoiceReminders(owner.id, webPause.invoiceId)).toEqual({
    mayStillArrive: true,
  });
  const readWebPauseJob = async () =>
    (
      await db
        .select()
        .from(whatsappDeliveries)
        .where(eq(whatsappDeliveries.id, webPauseJob.id))
    )[0];
  expect(await readWebPauseJob()).toMatchObject({
    state: "handoff",
    attemptToken: activeReminder!.attemptToken,
  });
  expect(
    await appDb.transaction((tx) =>
      recordHostedDeliveryOutcome(
        tx,
        space.id,
        webPauseJob.id,
        activeReminder!.attemptToken!,
        { kind: "proven_unsent" },
      ),
    ),
  ).toBe(true);
  expect(await readWebPauseJob()).toMatchObject({
    state: "blocked",
    attemptToken: null,
  });

  // Stage distinct deliveries while the owner is authorized so both forms of
  // the ban are checked against actual queued work.
  const pendingBanApproval = await approve("REMINDER-PENDING-BAN");
  const confirmedBanApproval = await approve("REMINDER-CONFIRMED-BAN");
  await run();
  await run();
  const deliveryForApproval = async (id: string) =>
    (
      await db
        .select()
        .from(whatsappDeliveries)
        .where(eq(whatsappDeliveries.reminderApprovalId, id))
    )[0];
  expect(await deliveryForApproval(pendingBanApproval.id)).toMatchObject({
    state: "queued",
  });
  expect(await deliveryForApproval(confirmedBanApproval.id)).toMatchObject({
    state: "queued",
  });

  const ownerReply = photo(11);
  await post(ownerReply);
  await db
    .update(whatsappEvents)
    .set({
      ownerReview: shortReview,
      reviewExpiresAt: new Date(Date.now() + 600_000),
    })
    .where(eq(whatsappEvents.id, (await event(ownerReply.id)).id));
  await run();
  expect(await job(ownerReply.id)).toMatchObject({ state: "queued" });
  const waitingTurn = text(
    person,
    "confirm",
    12,
    "wamid.synthetic-owner-fallback",
  );
  await post(waitingTurn);
  expect((await event(waitingTurn.id)).state).toBe("pending");

  const admin = await db
    .insert(users)
    .values({
      email: "hosted-whatsapp-admin@example.test",
      clerkUserId: "user_hosted_whatsapp_admin",
      emailVerifiedAt: past,
      role: "admin",
    })
    .returning();
  clerkAuth.mockResolvedValue({
    userId: admin[0].clerkUserId,
    sessionId: "sess_hosted_whatsapp_admin",
  });
  clerkGetUser.mockResolvedValue({
    id: admin[0].clerkUserId,
    banned: false,
    locked: false,
    deprovisioned: false,
    primaryEmailAddressId: "primary",
    emailAddresses: [
      {
        id: "primary",
        emailAddress: admin[0].email,
        verification: { status: "verified" },
      },
    ],
  });
  const { POST: ban } = await import("@/app/api/v1/admin/users/[id]/ban/route");
  const banOwner = () =>
    ban(
      new Request(`http://localhost:3000/api/v1/admin/users/${owner.id}/ban`, {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      }),
      { params: Promise.resolve({ id: owner.id }) },
    );
  const ownerState = async () =>
    (await db.select().from(users).where(eq(users.id, owner.id)))[0];
  clerkBanUser.mockImplementationOnce(async () => {
    expect(await ownerState()).toMatchObject({
      clerkBanPending: true,
      clerkBanned: false,
      bannedUntil: null,
    });
    throw new Error("Clerk unavailable after pending was committed");
  });
  expect((await banOwner()).status).toBe(500);
  expect(await ownerState()).toMatchObject({
    clerkBanPending: true,
    clerkBanned: false,
    bannedUntil: null,
  });

  const expectHeld = async (message: ReturnType<typeof photo>) => {
    await post(message);
    expect(await event(message.id)).toMatchObject({
      state: "held",
      resultCode: "INTAKE_HELD",
      recipientId: null,
    });
  };
  const expectBlockedDelivery = async (id: string, resultCode: string) => {
    expect(
      await reserveHostedDelivery(
        appDb,
        hostedWorkerConfig(process.env)!,
        space.id,
        id,
      ),
    ).toBeNull();
    expect(
      (
        await db
          .select()
          .from(whatsappDeliveries)
          .where(eq(whatsappDeliveries.id, id))
      )[0],
    ).toMatchObject({ state: "blocked", resultCode, attempts: 0 });
  };
  await expectHeld(photo(13));
  await expectBlockedDelivery(
    (await job(ownerReply.id))!.id,
    "OWNER_REVIEW_NO_LONGER_ELIGIBLE",
  );
  await expectBlockedDelivery(
    (await deliveryForApproval(pendingBanApproval.id)).id,
    "REMINDER_NO_LONGER_ELIGIBLE",
  );
  const blockedApproval = await approve("REMINDER-AFTER-BAN");
  await run();
  expect((await event(waitingTurn.id)).state).toBe("held");
  expect((await readApproval(blockedApproval.id)).state).toBe("blocked");
  expect(graph).toHaveBeenCalledTimes(3);

  clerkBanUser.mockResolvedValueOnce({
    id: owner.clerkUserId,
    banned: true,
    updatedAt: Date.now(),
    primaryEmailAddressId: "primary",
    emailAddresses: [
      {
        id: "primary",
        emailAddress: owner.email,
        verification: { status: "verified" },
      },
    ],
  });
  expect((await banOwner()).status).toBe(204);
  expect(clerkBanUser).toHaveBeenLastCalledWith(owner.clerkUserId);
  expect(await ownerState()).toMatchObject({
    clerkBanPending: false,
    clerkBanned: true,
    bannedUntil: null,
  });
  await expectHeld(photo(14));
  await expectBlockedDelivery(
    (await deliveryForApproval(confirmedBanApproval.id)).id,
    "REMINDER_NO_LONGER_ELIGIBLE",
  );
  const stop = text(person, "STOP", 15);
  await post(stop);
  expect(await event(stop.id)).toMatchObject({
    state: "applied",
    resultCode: "STOP_RECORDED",
  });
  expect(
    await db
      .select()
      .from(whatsappSuppressions)
      .where(eq(whatsappSuppressions.accountId, binding.id)),
  ).toMatchObject([{ phone: person }]);
}, 45_000);

it("only sends a fixed sandbox reply after signed scoped opt-in and never retries an uncertain request", async () => {
  const { POST: canary } =
    await import("@/app/api/internal/hosted-whatsapp/sandbox-canary/route");
  const person = "+12025550183";
  const other = "+12025550184";
  const start = Math.floor(Date.now() / 1000) - 30;
  const verifiedAt = new Date((start - 30) * 1000);
  const [owner] = await db
    .insert(users)
    .values({
      email: "sandbox-owner@example.test",
      name: "Sandbox Fixture Owner",
      emailVerifiedAt: verifiedAt,
    })
    .returning();
  const [workspace] = await db
    .insert(workspaces)
    .values({ ownerId: owner.id, name: "Sandbox Fixture" })
    .returning();
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: workspace.id, userId: owner.id, role: "owner" });
  const [binding] = await db
    .insert(whatsappAccounts)
    .values({
      workspaceId: workspace.id,
      wabaId: sandboxWabaId,
      phoneNumberId: sandboxPhoneNumberId,
      intakeEnabled: true,
      intakeSince: verifiedAt,
    })
    .returning();
  await db.insert(whatsappRecipients).values({
    workspaceId: workspace.id,
    accountId: binding.id,
    phone: person,
    ownerId: owner.id,
    verifiedAt,
    verificationReference: "synthetic sandbox recipient",
  });
  const project = "tgkpysathmrsngoavsqh";
  const settings = {
    VERCEL: "1",
    VERCEL_PROJECT_NAME: "cetld-next",
    VERCEL_PROJECT_ID: "prj_syntheticnext",
    NEXT_VERCEL_PROJECT_ID: "prj_syntheticnext",
    APP_ENV: "preview",
    APP_URL: "https://cetld-next.vercel.app",
    DISPATCH_ENABLED: "false",
    NEXT_SUPABASE_PROJECT_REF: project,
    DATABASE_URL: `postgresql://postgres.${project}:fixture@aws-0-local.pooler.supabase.com:6543/postgres`,
    DIRECT_URL: `postgresql://postgres:fixture@db.${project}.supabase.co:5432/postgres`,
    SUPABASE_URL: `https://${project}.supabase.co`,
    WHATSAPP_WEBHOOK_ENABLED: "true",
    WHATSAPP_WORKER_ENABLED: "true",
    WHATSAPP_SERVICE_REPLIES_ENABLED: "false",
    WHATSAPP_OWNER_REVIEW_ENABLED: "false",
    WHATSAPP_MEDIA_INTAKE_ENABLED: "false",
    WHATSAPP_REMINDERS_ENABLED: "false",
    WHATSAPP_APP_SECRET: callbackSecret,
    WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_ACCESS_TOKEN: "synthetic-canary-token",
    WHATSAPP_GRAPH_API_VERSION: "v23.0",
    CRON_SECRET: "synthetic-canary-worker-secret-only",
    WHATSAPP_SANDBOX_CANARY_ENABLED: "true",
    WHATSAPP_SANDBOX_WORKSPACE_ID: workspace.id,
    WHATSAPP_SANDBOX_RECIPIENT: person,
  };
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
  const graph = vi.fn(async (target: unknown, init?: RequestInit) => {
    expect(target).toBe(
      `https://graph.facebook.com/v23.0/${sandboxPhoneNumberId}/messages`,
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer synthetic-canary-token" },
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      messaging_product: "whatsapp",
      to: person.slice(1),
      type: "text",
      text: { body: sandboxReply, preview_url: false },
    });
    return Response.json({
      messaging_product: "whatsapp",
      contacts: [{ wa_id: person.slice(1) }],
      messages: [{ id: "wamid.synthetic-canary" }],
    });
  });
  vi.stubGlobal("fetch", graph);
  const post = async (phone: string, body: string, offset: number) => {
    const message = {
      ...textMessage(phone, body),
      timestamp: String(start + offset),
    };
    const submit = () =>
      postWebhook(
        signed({ messages: [message] }, sandboxPhoneNumberId, sandboxWabaId),
      );
    expect((await submit()).status).toBe(200);
    return submit;
  };
  const invoke = (secret = settings.CRON_SECRET) =>
    canary(
      new Request(
        "https://cetld-next.vercel.app/api/internal/hosted-whatsapp/sandbox-canary",
        {
          method: "POST",
          headers: { authorization: `Bearer ${secret}` },
        },
      ),
    );
  const status = async () => (await (await invoke()).json()).status;
  const jobs = () =>
    db
      .select()
      .from(whatsappDeliveries)
      .where(eq(whatsappDeliveries.accountId, binding.id));
  try {
    expect((await invoke("invalid")).status).toBe(404);
    for (const [key, wrong] of Object.entries({
      DISPATCH_ENABLED: "true",
      APP_URL: "https://cetldnew.vercel.app",
      VERCEL_PROJECT_NAME: "cetld_new",
      NEXT_SUPABASE_PROJECT_REF: "synthetichosted12345",
      WHATSAPP_REMINDERS_ENABLED: "true",
      WHATSAPP_SANDBOX_CANARY_ENABLED: "false",
      WHATSAPP_GRAPH_API_VERSION: "v23.0/unsafe",
      WHATSAPP_SANDBOX_RECIPIENT: "unset",
    })) {
      vi.stubEnv(key, wrong);
      expect((await invoke()).status).toBe(404);
      vi.stubEnv(key, settings[key as keyof typeof settings]);
    }
    await post(person, sandboxPing, 0);
    expect(await status()).toBe("no_eligible_ping");
    await post(person, "START CETLD SERVICE", 1);
    await post(other, sandboxPing, 2);
    await post(person, "invoice status", 3);
    expect(await status()).toBe("no_eligible_ping");
    expect(graph).not.toHaveBeenCalled();

    const replay = await post(person, sandboxPing, 4);
    vi.stubEnv("WHATSAPP_SANDBOX_WORKSPACE_ID", randomUUID());
    expect(await status()).toBe("no_eligible_ping");
    vi.stubEnv("WHATSAPP_SANDBOX_WORKSPACE_ID", workspace.id);
    await db
      .update(whatsappAccounts)
      .set({ wabaId: "999888777" })
      .where(eq(whatsappAccounts.id, binding.id));
    expect(await status()).toBe("no_eligible_ping");
    await db
      .update(whatsappAccounts)
      .set({ wabaId: sandboxWabaId })
      .where(eq(whatsappAccounts.id, binding.id));
    await db
      .update(whatsappWorkerControl)
      .set({ workerPaused: true })
      .where(eq(whatsappWorkerControl.id, 1));
    expect(await status()).toBe("no_eligible_ping");
    await db
      .update(whatsappWorkerControl)
      .set({ workerPaused: false, servicePaused: true })
      .where(eq(whatsappWorkerControl.id, 1));
    expect(await status()).toBe("no_eligible_ping");
    await db
      .update(whatsappWorkerControl)
      .set({ servicePaused: false })
      .where(eq(whatsappWorkerControl.id, 1));
    expect((await Promise.all([status(), status()])).sort()).toEqual([
      "accepted",
      "no_eligible_ping",
    ]);
    expect(graph).toHaveBeenCalledOnce();
    expect((await replay()).status).toBe(200);
    expect(await status()).toBe("no_eligible_ping");
    expect(await jobs()).toMatchObject([
      { state: "accepted", providerMessageId: "wamid.synthetic-canary" },
    ]);

    await post(person, sandboxPing, 5);
    graph.mockRejectedValueOnce(new Error("synthetic transport interruption"));
    expect(await status()).toBe("uncertain");
    expect(await status()).toBe("no_eligible_ping");
    expect(await jobs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ state: "ambiguous", attempts: 1 }),
      ]),
    );
    expect(graph).toHaveBeenCalledTimes(2);
    await post(person, sandboxPing, 6);
    await post(person, "STOP", 7);
    expect(await status()).toBe("no_eligible_ping");
    expect(graph).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
}, 25_000);
