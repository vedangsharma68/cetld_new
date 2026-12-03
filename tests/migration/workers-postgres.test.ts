import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { and, desc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { rehearseSyntheticTransfer } from "../../scripts/migration/rehearse-synthetic-transfer";
import { createNativePostgresFixture } from "../fixtures/native-postgres.mjs";
import { coreFixture } from "./core-fixture";
import { financialFixture } from "./financial-fixture";
import { POST as postWhatsApp } from "@/app/api/whatsapp/route";
import { expectedAdmissionRevision } from "../../automation/whatsapp/admission-revision.mjs";
import {
  customers,
  invoices,
  invoiceLifecycleProposals,
  invoiceCorrectionAudits,
  invoiceReopeningProposals,
  paymentReversals,
  payments,
  users,
  workspaceMembers,
  workspaceSettings,
  workspaces,
} from "@/server/db/schema";
import { workerFlags, type WorkerEnv } from "@/server/modules/workers/config";
import {
  openWorkerDatabase,
  type WorkerDb,
  type WorkerTx,
} from "@/server/modules/workers/db";
import {
  dispatchOne,
  dispatchFixtureHandoff,
  enqueueReply,
  recordFakeReceipt,
  reserveFixtureHandoff,
  TransportError,
} from "@/server/modules/workers/dispatch";
import { setFixtureDeliveryPaused } from "@/server/modules/workers/delivery-control";
import { frameDigest } from "@/server/modules/workers/delivery-frame";
import { getWorkerHealth } from "@/server/modules/workers/health";
import { planFixtureReminderApproval } from "@/server/modules/workers/reminders";
import { mapSyntheticWhatsApp } from "@/server/modules/workers/fixture-mapping";
import { enqueueInbound } from "@/server/modules/workers/inbound";
import { readFixtureInvoiceFile } from "@/server/modules/workers/invoice-files";
import {
  inbox,
  consentEvidence,
  deliveryControl,
  fixtureInvoiceFiles,
  invoiceEffects,
  invoiceTurns,
  mediaFixtures,
  outbox,
  privacyFixtures,
  receipts,
  recipients,
  reminders,
  reviewConfirmations,
  retainedQueue,
  suppressions,
  workspaceSuppressions,
} from "@/server/modules/workers/schema";
import { runWorker } from "@/server/modules/workers/runtime";
import { handleTestWhatsAppWebhook } from "@/server/modules/workers/whatsapp-webhook";

let native: Awaited<ReturnType<typeof createNativePostgresFixture>> | undefined;
let connection: ReturnType<typeof openWorkerDatabase> | undefined;
let db: WorkerDb;
let env: WorkerEnv;
const past = new Date("2020-01-01T00:00:00Z");
const future = new Date("2099-01-01T00:00:00Z");

async function freeLoopbackPort() {
  const server = createServer();
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  const address = server.address();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  if (!address || typeof address === "string")
    throw new Error("No loopback fixture port");
  return address.port;
}

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const nativeEntry = require.resolve(
    `@embedded-postgres/${process.platform}-${process.arch}`,
  );
  // This pinned dependency ships symlink metadata when npm ci ignores scripts.
  execFileSync(process.execPath, [
    resolve(nativeEntry, "../../scripts/hydrate-symlinks.js"),
  ]);
  const port = await freeLoopbackPort();
  native = await createNativePostgresFixture({ port });
  await native.initialise();
  await native.start();
  const baseUrl = `postgresql://postgres:local-fixture-only@127.0.0.1:${port}`;
  const admin = postgres(`${baseUrl}/postgres`, { ssl: false });
  try {
    await admin`create database cetld_workers_test`;
  } finally {
    await admin.end();
  }
  env = {
    APP_ENV: "test",
    NEWAPP_WORKER_DATABASE_URL: `${baseUrl}/cetld_workers_test`,
    NEWAPP_WORKER_HEALTH_SECRET: "local-worker-health-fixture-secret",
    ...Object.fromEntries(
      Object.values(workerFlags).map((flag) => [flag, "true"]),
    ),
  };
  connection = openWorkerDatabase(env);
  db = connection.db;
  await migrate(db, { migrationsFolder: "src/server/db/migrations" });
  await migrate(db, {
    migrationsFolder: "src/server/modules/workers/migrations",
    migrationsSchema: "worker_fixture_history",
  });
}, 45000);

afterAll(async () => {
  try {
    await connection?.close();
  } finally {
    await native?.stop();
  }
});

beforeEach(async () => {
  await db.execute(
    sql`truncate table public.users, worker_fixture.phone_suppressions cascade`,
  );
});

async function seed() {
  const [owner] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@fixture.invalid` })
    .returning();
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Fixture", ownerId: owner.id })
    .returning();
  const workspaceId = workspace.id;
  await db
    .insert(workspaceSettings)
    .values({ workspaceId, businessName: "Fixture Tools" });
  await db
    .insert(workspaceMembers)
    .values({ workspaceId, userId: owner.id, role: "owner" });
  const [customer] = await db
    .insert(customers)
    .values({ workspaceId, name: "Synthetic recipient", phone: fixturePhone })
    .returning();
  const [recipient] = await db
    .insert(recipients)
    .values({
      workspaceId,
      customerId: customer.id,
      fixturePhone,
      consentedAt: past,
    })
    .returning();
  await seedPrivacy(workspaceId, recipient.id);
  const [invoice] = await db
    .insert(invoices)
    .values({
      workspaceId,
      ownerId: owner.id,
      customerId: customer.id,
      invoiceNumber: randomUUID(),
      amount: "125.00",
      currency: "INR",
      dueDate: "2020-01-01",
      financialStatus: "sent",
      issuedAt: past,
      followupState: "scheduled",
      nextFollowUpAt: past,
      automationVersion: 1n,
      lifecycleRiskVerified: true,
      metadata: { invoice_direction: "receivable" },
    })
    .returning();
  const approval = await db.transaction((tx) =>
    planFixtureReminderApproval(tx, {
      workspaceId,
      recipientId: recipient.id,
      invoiceId: invoice.id,
    }),
  );
  const [occurrence] = await db
    .insert(reminders)
    .values({
      workspaceId,
      recipientId: recipient.id,
      invoiceId: invoice.id,
      scheduledFor: past,
      revision: invoice.revision,
      epoch: invoice.automationVersion,
      approval,
    })
    .returning();
  return {
    workspaceId,
    recipientId: recipient.id,
    customerId: customer.id,
    ownerId: owner.id,
    invoice,
    occurrence,
  };
}

const fixturePhone = "+12025550124";
const wabaId = "1234567890";
const phoneNumberId = "9876543210";
const callbackSecret = "synthetic-meta-signature-only-secret";
const verifyToken = "synthetic-meta-verification-only-token";
const webhookUrl = "http://127.0.0.1/api/whatsapp";

async function seedPrivacy(workspaceId: string, recipientId: string) {
  await db.insert(privacyFixtures).values({
    workspaceId,
    recipientId,
    snapshot: { terms: [], localTerms: [], values: [], identifiers: [] },
  });
}

async function stageTestReply(
  tx: WorkerTx,
  scope: {
    workspaceId: string;
    recipientId: string;
    key: string;
  },
  body = "A fixture reply.",
) {
  await tx
    .insert(inbox)
    .values({
      id: scope.key,
      ...scope,
      kind: "ping",
      state: "done",
      finishedAt: new Date(),
      callbackDigest: "a".repeat(64),
      replyText: body,
    })
    .onConflictDoNothing();
  return enqueueReply(tx, scope);
}

function fixtureSnapshot(workspaceId: string) {
  return {
    format: "synthetic-whatsapp-fixture/v1",
    workspace_id: workspaceId,
    configured_owner_phone: fixturePhone,
    bindings: [],
    global_suppressions: [],
    queue: [],
  };
}

function ownerBinding(ownerId: string) {
  return {
    id: randomUUID(),
    audience: "owner",
    phone: fixturePhone,
    verification: {
      id: randomUUID(),
      phone: fixturePhone,
      requested_by: ownerId,
      verified_at: past.toISOString(),
      expires_at: "2020-01-01T00:10:00Z",
    },
  };
}

async function registerOwner(scope: { workspaceId: string; ownerId: string }) {
  const owner = ownerBinding(scope.ownerId);
  await db
    .update(recipients)
    .set({ fixturePhone: null })
    .where(
      and(
        eq(recipients.workspaceId, scope.workspaceId),
        eq(recipients.fixturePhone, fixturePhone),
      ),
    );
  await mapSyntheticWhatsApp(env, {
    ...fixtureSnapshot(scope.workspaceId),
    bindings: [owner],
  });
  await seedPrivacy(scope.workspaceId, owner.id);
  return owner.id;
}

function webhookEnv(workspaceId: string) {
  return {
    ...env,
    NEWAPP_WHATSAPP_WEBHOOK: "true",
    NEWAPP_WHATSAPP_APP_SECRET: callbackSecret,
    NEWAPP_WHATSAPP_VERIFY_TOKEN: verifyToken,
    NEWAPP_WHATSAPP_WABA_ID: wabaId,
    NEWAPP_WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
    NEWAPP_WHATSAPP_FIXTURE_WORKSPACE_ID: workspaceId,
  };
}

function callback(
  value: Record<string, unknown>,
  overrides: {
    signed?: boolean;
    waba?: string;
    phoneNumberId?: string;
  } = {},
) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: overrides.waba ?? wabaId,
        changes: [
          {
            field: "messages",
            value: {
              metadata: {
                phone_number_id: overrides.phoneNumberId ?? phoneNumberId,
              },
              ...value,
            },
          },
        ],
      },
    ],
  });
  const signature = createHmac(
    "sha256",
    overrides.signed === false ? "wrong" : callbackSecret,
  )
    .update(body)
    .digest("hex");
  return new Request(webhookUrl, {
    method: "POST",
    body,
    headers: { "x-hub-signature-256": `sha256=${signature}` },
  });
}

function incomingText(text: string, from = fixturePhone) {
  return {
    id: "wamid.test-message",
    from: from.slice(1),
    type: "text",
    text: { body: text },
  };
}

it("handles Meta verification behind both test flags and rejects unauthenticated or nonfixture callbacks", async () => {
  const { workspaceId, recipientId } = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone })
    .where(eq(recipients.id, recipientId));
  const settings = webhookEnv(workspaceId);
  const challenge = new Request(
    `${webhookUrl}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=01234`,
  );
  expect((await handleTestWhatsAppWebhook(challenge, env)).status).toBe(404);
  expect(
    (
      await handleTestWhatsAppWebhook(challenge, {
        ...settings,
        VERCEL_ENV: "production",
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await handleTestWhatsAppWebhook(challenge, {
        ...settings,
        NEWAPP_WORKER_INBOUND: "false",
      })
    ).status,
  ).toBe(404);
  expect(
    await (await handleTestWhatsAppWebhook(challenge, settings)).text(),
  ).toBe("01234");
  const wrongChallenge = new Request(
    challenge.url.replace(verifyToken, "wrong"),
  );
  expect(
    (await handleTestWhatsAppWebhook(wrongChallenge, settings)).status,
  ).toBe(403);
  const ping = { messages: [incomingText("ping")] };
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(ping, { signed: false }),
        settings,
      )
    ).status,
  ).toBe(403);
  expect(
    (await handleTestWhatsAppWebhook(callback(ping, { waba: "123" }), settings))
      .status,
  ).toBe(200);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(ping, { phoneNumberId: "456" }),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [incomingText("ping", "+12025550125")] }),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await handleTestWhatsAppWebhook(callback(ping), {
        ...settings,
        NEWAPP_WORKER_DATABASE_URL:
          "postgresql://test:fixture@192.0.2.1:5432/cetld_workers_test",
      })
    ).status,
  ).toBe(503);
  expect(await db.select().from(inbox)).toEqual([]);
});

it("deduplicates signed opt-outs and revokes consent before acknowledging the callback", async () => {
  const { workspaceId, recipientId } = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone })
    .where(eq(recipients.id, recipientId));
  const settings = webhookEnv(workspaceId);
  const message = { messages: [incomingText("STOP")] };
  for (let index = 0; index < 2; index++) {
    expect(
      (await handleTestWhatsAppWebhook(callback(message), settings)).status,
    ).toBe(200);
  }
  expect((await db.select().from(recipients))[0].revokedAt).toBeInstanceOf(
    Date,
  );
  expect(await db.select().from(inbox)).toMatchObject([
    { kind: "opt_out", state: "queued" },
  ]);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [incomingText("ping")] }),
        settings,
      )
    ).status,
  ).toBe(409);
  expect(await runWorker("inbound", settings)).toMatchObject({
    status: "ok",
    done: 1,
  });
  expect(await db.select().from(outbox)).toEqual([]);
});

it("maps synthetic verified owners, customer consent and non-runnable queue history atomically", async () => {
  const scope = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone: null })
    .where(eq(recipients.id, scope.recipientId));
  const owner = ownerBinding(scope.ownerId);
  const customerPhone = "+12025550125";
  await db
    .update(customers)
    .set({ phone: customerPhone })
    .where(eq(customers.id, scope.customerId));
  const consentId = randomUUID();
  const customer = {
    id: randomUUID(),
    audience: "customer",
    phone: customerPhone,
    customer_id: scope.customerId,
    consent: {
      id: consentId,
      categories: ["customer_service"],
      source: "inbound_message",
      consent_text_version: "fixture-v1",
      consented_at: past.toISOString(),
      revoked_at: null,
      revoked_via: null,
    },
  };
  const queueScope = {
    created_at: past.toISOString(),
    attempts: 2,
    next_attempt_at: future.toISOString(),
  };
  const input = {
    ...fixtureSnapshot(scope.workspaceId),
    bindings: [owner, customer],
    queue: [
      {
        ...queueScope,
        direction: "inbound",
        recipient_id: owner.id,
        phone: fixturePhone,
        source_id: "2147483648",
        provider_message_id: "fixture-received",
        status: "processing",
      },
      {
        ...queueScope,
        direction: "outbound",
        recipient_id: customer.id,
        phone: customerPhone,
        source_id: randomUUID(),
        provider_message_id: null,
        idempotency_key: "reply:fixture-received",
        status: "unknown",
      },
      {
        ...queueScope,
        direction: "outbound",
        recipient_id: customer.id,
        phone: customerPhone,
        source_id: randomUUID(),
        provider_message_id: "fixture-delivered",
        idempotency_key: "reply:fixture-old",
        status: "delivered",
      },
    ],
  };
  const forged = {
    ...owner,
    verification: {
      ...owner.verification,
      requested_by: randomUUID(),
    },
  };
  await expect(
    mapSyntheticWhatsApp(env, { ...input, bindings: [forged, customer] }),
  ).rejects.toThrow("FIXTURE_OWNER_UNVERIFIED");
  await expect(
    mapSyntheticWhatsApp(env, {
      ...input,
      queue: [{ ...input.queue[0], phone: customerPhone }],
    }),
  ).rejects.toThrow("FIXTURE_QUEUE_SCOPE_MISMATCH");
  expect(await db.select().from(consentEvidence)).toEqual([]);
  expect(await db.select().from(retainedQueue)).toEqual([]);
  expect(await mapSyntheticWhatsApp(env, input)).toEqual({
    bindings: 2,
    held: 2,
    terminal: 1,
  });
  expect(await db.select().from(consentEvidence)).toMatchObject([
    {
      id: consentId,
      recipientId: customer.id,
      source: "inbound_message",
      categories: ["customer_service"],
    },
  ]);
  expect(await db.select().from(retainedQueue)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceId: "2147483648",
        providerMessageId: "fixture-received",
        sourceState: "processing",
        attempts: 2,
        disposition: "held",
      }),
      expect.objectContaining({
        sourceKey: "reply:fixture-received",
        sourceState: "unknown",
        disposition: "held",
      }),
      expect.objectContaining({
        sourceKey: "reply:fixture-old",
        sourceState: "delivered",
        disposition: "terminal",
      }),
    ]),
  );
  expect(await db.select().from(inbox)).toEqual([]);
  expect(await db.select().from(outbox)).toEqual([]);
  const replay = { ...incomingText("ping"), id: "fixture-received" };
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [replay] }),
        webhookEnv(scope.workspaceId),
      )
    ).status,
  ).toBe(200);
  expect(await db.select().from(inbox)).toEqual([]);
  await seedPrivacy(scope.workspaceId, customer.id);
  const approval = await db.transaction((tx) =>
    planFixtureReminderApproval(tx, {
      workspaceId: scope.workspaceId,
      invoiceId: scope.invoice.id,
      recipientId: customer.id,
    }),
  );
  await db
    .update(reminders)
    .set({ recipientId: customer.id, approval })
    .where(eq(reminders.id, scope.occurrence.id));
  await db.transaction((tx) =>
    stageTestReply(tx, {
      workspaceId: scope.workspaceId,
      recipientId: customer.id,
      key: randomUUID(),
    }),
  );
  expect(await runWorker("reminders", env)).toMatchObject({ queued: 1 });
  expect(await runWorker("outbound", env, { fakeSend: true })).toMatchObject({
    sent: 1,
    blocked: 1,
  });
  expect(
    await db.select().from(outbox).where(eq(outbox.kind, "reminder")),
  ).toMatchObject([{ errorCode: "CONSENT_UNVERIFIED" }]);
});

it("keeps a signed STOP from an unbound phone effective after a synthetic binding", async () => {
  const scope = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone: null })
    .where(eq(recipients.id, scope.recipientId));
  const settings = webhookEnv(scope.workspaceId);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [incomingText("STOP")] }),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(await db.select().from(suppressions)).toMatchObject([
    { phone: fixturePhone, sourceMessageId: "wamid.test-message" },
  ]);
  expect(await db.select().from(inbox)).toEqual([]);
  const ownerId = await registerOwner(scope);
  await db.transaction((tx) =>
    stageTestReply(tx, {
      workspaceId: scope.workspaceId,
      recipientId: ownerId,
      key: randomUUID(),
    }),
  );
  expect(
    await runWorker("outbound", settings, { fakeSend: true }),
  ).toMatchObject({ blocked: 1 });
  expect(await db.select().from(outbox)).toMatchObject([
    { errorCode: "CONSENT_REVOKED" },
  ]);
  expect(await db.select().from(receipts)).toEqual([]);
});

it("retains a workspace suppression separately from a global STOP", async () => {
  const first = await seed();
  const other = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone: null })
    .where(eq(recipients.id, first.recipientId));
  const owner = ownerBinding(first.ownerId);
  await mapSyntheticWhatsApp(env, {
    ...fixtureSnapshot(first.workspaceId),
    bindings: [owner],
    workspace_suppressions: [
      {
        phone: fixturePhone,
        suppressed_at: past.toISOString(),
        source_message_id: "fixture-workspace-stop",
        reason: "manual",
      },
    ],
  });
  await seedPrivacy(first.workspaceId, owner.id);
  const otherOwner = await registerOwner(other);
  for (const [workspaceId, recipientId] of [
    [first.workspaceId, owner.id],
    [other.workspaceId, otherOwner],
  ]) {
    await db.transaction((tx) =>
      stageTestReply(tx, { workspaceId, recipientId, key: randomUUID() }),
    );
  }
  expect(await runWorker("outbound", env, { fakeSend: true })).toMatchObject({
    sent: 1,
    blocked: 1,
  });
  expect(await db.select().from(workspaceSuppressions)).toMatchObject([
    {
      workspaceId: first.workspaceId,
      sourceMessageId: "fixture-workspace-stop",
      reason: "manual",
    },
  ]);
  expect(await db.select().from(suppressions)).toEqual([]);
  expect(
    await db.select().from(outbox).where(eq(outbox.recipientId, owner.id)),
  ).toMatchObject([{ errorCode: "CONSENT_REVOKED" }]);
});

it("reviews an invoice reference with no media in the verified recipient scope", async () => {
  const recipient = await seed();
  const foreign = await seed();
  await registerOwner(recipient);
  const mediaId = "fixture-foreign-media";
  await db.insert(mediaFixtures).values({
    workspaceId: foreign.workspaceId,
    recipientId: foreign.recipientId,
    mediaId,
    mimeType: "application/pdf",
    bytes: Buffer.from("%PDF-1.7"),
  });
  const settings = webhookEnv(recipient.workspaceId);
  const request = callback({
    messages: [
      {
        id: "wamid.foreign-media-probe",
        from: fixturePhone.slice(1),
        type: "document",
        document: { id: mediaId, mime_type: "application/pdf" },
      },
    ],
  });
  expect((await handleTestWhatsAppWebhook(request, settings)).status).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({
    status: "ok",
    review: 1,
  });
  expect(await db.select().from(inbox)).toMatchObject([
    {
      state: "review",
      errorCode: "FIXTURE_MEDIA_UNAVAILABLE",
      invoiceReview: null,
    },
  ]);
  expect(await db.select().from(outbox)).toEqual([]);
});

it("wires a signed image through local OCR, the review database, fake dispatch and delivery callbacks", async () => {
  const scope = await seed();
  const { workspaceId, invoice } = scope;
  const recipientId = await registerOwner(scope);
  const settings = webhookEnv(workspaceId);
  const mediaId = "synthetic-media-id";
  await db.insert(mediaFixtures).values({
    workspaceId,
    recipientId,
    mediaId,
    mimeType: "image/png",
    bytes: await readFile(
      new URL("../fixtures/smart-gst-invoice.png", import.meta.url),
    ),
  });
  const image = {
    messages: [
      {
        id: "wamid.fixture-invoice",
        from: fixturePhone.slice(1),
        type: "image",
        image: { id: mediaId, mime_type: "image/png" },
      },
    ],
  };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  try {
    expect((await postWhatsApp(callback(image))).status).toBe(200);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(
    (await handleTestWhatsAppWebhook(callback(image), settings)).status,
  ).toBe(200);
  expect(await db.select().from(inbox)).toMatchObject([
    { kind: "invoice_review", state: "queued", invoiceReview: null },
  ]);
  expect(await runWorker("inbound", settings)).toMatchObject({
    status: "ok",
    done: 1,
  });
  const [review] = await db.select().from(inbox);
  expect(review.invoiceReview).toMatchObject({
    stage: "incomplete",
    extractionRoute: "offline",
    invoice: {
      direction: "uncertain",
      total: 4490,
      tax: 684.9,
      currency: "INR",
      lineItems: [{ amount: 2535 }, { amount: 1270 }],
    },
  });
  expect(review.replyText).toMatch(/Tax: INR 684\.9/);
  expect(await db.select().from(invoices)).toEqual([invoice]);
  const [job] = await db.select().from(outbox);
  expect(job).toMatchObject({ kind: "reply", key: review.id, state: "queued" });
  expect(await runWorker("outbound", settings)).toMatchObject({
    mode: "dry-run",
    candidates: 1,
  });
  expect(await db.select().from(receipts)).toEqual([]);
  expect(
    await runWorker("outbound", settings, { fakeSend: true }),
  ).toMatchObject({ mode: "fake-send", sent: 1 });
  const status = (id: string) => ({
    statuses: [
      { id, recipient_id: fixturePhone.slice(1), status: "delivered" },
    ],
  });
  expect(
    (await handleTestWhatsAppWebhook(callback(status(job.id)), settings))
      .status,
  ).toBe(200);
  expect((await db.select().from(receipts))[0].observedAt).toBeNull();
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(status(`fixture-wamid.${job.id}`)),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({
    status: "ok",
    done: 1,
  });
  expect(await db.select().from(receipts)).toMatchObject([
    { outboxId: job.id, observedAt: expect.any(Date) },
  ]);

  const issued = { messages: [incomingText("Issued by me")] };
  for (const payload of [issued, issued]) {
    expect(
      (await handleTestWhatsAppWebhook(callback(payload), settings)).status,
    ).toBe(200);
  }
  expect(await runWorker("inbound", settings)).toMatchObject({ done: 1 });
  const [direction] = await db
    .select()
    .from(inbox)
    .where(eq(inbox.kind, "review_choice"));
  expect(direction.invoiceReview).toMatchObject({
    sourceMessageId: review.id,
    invoice: { ...review.invoiceReview?.invoice, direction: "receivable" },
    ownerProvidedFacts: {
      direction: { value: "receivable", sourceMessageId: direction.id },
    },
  });
  expect(direction.replyText).not.toMatch(/Did you issue this invoice/);
  expect(direction.replyText).toContain("Tax: INR 684.9");
  expect(await db.select().from(invoices)).toEqual([invoice]);

  const replacement = {
    ...image.messages[0],
    id: "wamid.fixture-invoice-replacement",
  };
  const cancel = { ...incomingText("cancel"), id: "wamid.fixture-cancel" };
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [replacement, cancel] }),
        settings,
      )
    ).status,
  ).toBe(200);
  await db.transaction(async (tx) => {
    await tx
      .select()
      .from(inbox)
      .where(eq(inbox.state, "queued"))
      .orderBy(inbox.createdAt, inbox.id)
      .limit(1)
      .for("update");
    // A concurrent drain cannot apply the choice to the old review while
    // the new photo is locked by another worker.
    expect(await runWorker("inbound", settings)).toEqual({ status: "ok" });
  });
  expect(await runWorker("inbound", settings)).toMatchObject({ done: 2 });
  const photos = await db
    .select()
    .from(inbox)
    .where(eq(inbox.kind, "invoice_review"))
    .orderBy(inbox.createdAt);
  expect(photos[1].invoiceReview).toMatchObject({
    invoice: { ...review.invoiceReview?.invoice, direction: "uncertain" },
  });
  expect(photos[1].replyText).toContain("Did you issue this invoice");
  const [cancellation] = await db
    .select()
    .from(inbox)
    .where(eq(inbox.reviewChoice, "cancel"));
  expect(cancellation).toMatchObject({
    invoiceReview: { sourceMessageId: photos[1].id, stage: "canceled" },
    replyText: "Invoice review canceled. Nothing was saved.",
  });
  expect(
    (
      await db.select().from(recipients).where(eq(recipients.id, recipientId))
    )[0].revokedAt,
  ).toBeNull();
  expect(
    (await db.select().from(outbox)).filter((row) => row.state === "queued"),
  ).toHaveLength(3);
  expect(await db.select().from(invoices)).toEqual([invoice]);

  const stop = { ...incomingText("STOP"), id: "wamid.fixture-stop-owner" };
  expect(
    (await handleTestWhatsAppWebhook(callback({ messages: [stop] }), settings))
      .status,
  ).toBe(200);
  expect(
    (
      await db.select().from(recipients).where(eq(recipients.id, recipientId))
    )[0].revokedAt,
  ).toBeInstanceOf(Date);
  expect(
    await runWorker("outbound", settings, { fakeSend: true }),
  ).toMatchObject({ blocked: 3 });
  expect(await db.select().from(receipts)).toHaveLength(1);
}, 60_000);

it("rehearses an atomic snapshot transfer and reconciles IDs, exact decimals and original bytes", async () => {
  const core = coreFixture();
  const [owner] = core.users;
  const [workspace] = core.workspaces;
  const [customer] = core.customers;
  const customerPhone = "+12025550125";
  Object.assign(customer, { phone: customerPhone });
  const otherOwner = {
    ...owner,
    id: randomUUID(),
    email: "other@fixture.invalid",
  };
  const otherWorkspace = {
    ...workspace,
    id: randomUUID(),
    owner_id: otherOwner.id,
    slug: "second-business",
  };
  core.users.push(otherOwner);
  core.workspaces.push(otherWorkspace);
  core.members.push({
    ...core.members[0]!,
    workspace_id: otherWorkspace.id,
    user_id: otherOwner.id,
  });

  const financial = financialFixture();
  const [invoice] = financial.invoices;
  const [payment] = financial.payments;
  const at = payment.created_at;
  const amount = "9007199254740993.01";
  invoice.total_amount = amount;
  invoice.amount_paid = "0.00";
  payment.amount = "9007199254740992.99";
  const second = {
    ...invoice,
    id: randomUUID(),
    invoice_number: "I-2",
    total_amount: "20.10",
    amount_paid: "0.01",
  };
  const finalPayment = {
    ...payment,
    id: randomUUID(),
    invoice_id: second.id,
    amount: "0.01",
  };
  const third = {
    ...invoice,
    id: randomUUID(),
    invoice_number: "I-3",
    currency: "USD",
    status: "draft",
    total_amount: "104.90",
  };
  financial.invoices.push(second, third);
  financial.payments.push(finalPayment);
  const proposalId = randomUUID();
  const reversalId = randomUUID();
  const history = {
    invoice_reopening_proposals: [
      {
        id: proposalId,
        workspace_id: workspace.id,
        owner_id: owner.id,
        phone: fixturePhone,
        invoice_id: invoice.id,
        source_message_id: "synthetic-reopening",
        invoice_number: invoice.invoice_number,
        currency: "INR",
        amount: payment.amount,
        expected_updated_at: at,
        ledger_fingerprint: "fixture-ledger",
        payment_ids: [payment.id],
        state: "confirmed",
        created_at: at,
        expires_at: at,
        decision_message_id: "synthetic-approval",
        result: { preserved: true },
      },
    ],
    payment_reversals: [
      {
        id: reversalId,
        workspace_id: workspace.id,
        invoice_id: invoice.id,
        payment_id: payment.id,
        proposal_id: proposalId,
        amount: payment.amount,
        actor_id: owner.id,
        reason: "owner_invoice_reopening",
        recorded_at: at,
      },
    ],
    invoice_number_sequences: [
      {
        workspace_id: workspace.id,
        invoice_year: 2026,
        last_value: "9007199254740993",
      },
    ],
  };
  const [png, pdf] = await Promise.all([
    readFile(new URL("../fixtures/smart-gst-invoice.png", import.meta.url)),
    readFile(new URL("../fixtures/payable.pdf", import.meta.url)),
  ]);
  const jpg = await sharp(png).jpeg().toBuffer();
  const assets = [
    {
      invoiceId: invoice.id,
      extension: "png",
      mimeType: "image/png",
      bytes: png,
    },
    {
      invoiceId: second.id,
      extension: "pdf",
      mimeType: "application/pdf",
      bytes: pdf,
    },
    {
      invoiceId: third.id,
      extension: "jpg",
      mimeType: "image/jpeg",
      bytes: jpg,
    },
  ].map((asset) => ({
    ...asset,
    id: randomUUID(),
    name: `synthetic-invoice.${asset.extension}`,
    path: `synthetic-originals/${asset.invoiceId}.${asset.extension}`,
    sha256: createHash("sha256").update(asset.bytes).digest("hex"),
  }));
  const files = new Map(
    assets.map(({ path, bytes, sha256 }) => [path, { bytes, sha256 }]),
  );

  const verifiedOwner = ownerBinding(owner.id);
  const recipientId = randomUUID();
  const consentId = randomUUID();
  const snapshot = {
    format: "synthetic-snapshot-transfer/v1",
    core: {
      ...core,
      ...financial,
      ...history,
      identities: [
        {
          user_id: owner.id,
          provider: "google",
          provider_id: "synthetic-google-subject",
          identity_data: {
            sub: "synthetic-google-subject",
            email: owner.email,
            email_verified: true,
          },
        },
      ],
      invoice_files: assets.map((asset) => ({
        id: asset.id,
        workspace_id: workspace.id,
        invoice_id: asset.invoiceId,
        file_name: asset.name,
        storage_path: asset.path,
        mime_type: asset.mimeType,
        size_bytes: String(asset.bytes.length),
        created_at: at,
        updated_at: at,
      })),
    },
    whatsapp: [
      {
        ...fixtureSnapshot(workspace.id),
        bindings: [
          verifiedOwner,
          {
            audience: "customer",
            id: recipientId,
            phone: customerPhone,
            customer_id: customer.id,
            consent: {
              id: consentId,
              categories: ["customer_service", "invoice_updates"],
              source: "owner_attestation",
              consent_text_version: "fixture-v1",
              consented_at: at,
              revoked_at: null,
              revoked_via: null,
            },
          },
        ],
        queue: [
          {
            direction: "outbound",
            source_id: "synthetic-held",
            recipient_id: recipientId,
            phone: customerPhone,
            idempotency_key: "original-retry-key",
            provider_message_id: null,
            status: "unknown",
            attempts: 3,
            created_at: at,
            next_attempt_at: future.toISOString(),
          },
          {
            direction: "inbound",
            source_id: "synthetic-terminal",
            recipient_id: verifiedOwner.id,
            phone: fixturePhone,
            provider_message_id: "original-inbound-key",
            status: "done",
            attempts: 1,
            created_at: at,
            next_attempt_at: null,
          },
        ],
        global_suppressions: [
          {
            phone: "+12025550128",
            suppressed_at: at,
            source_message_id: "synthetic-stop",
          },
        ],
        workspace_suppressions: [
          {
            phone: "+12025550129",
            suppressed_at: at,
            source_message_id: null,
            reason: "manual",
          },
        ],
      },
      { ...fixtureSnapshot(otherWorkspace.id), configured_owner_phone: null },
    ],
  };
  const empty = async () => {
    expect(await db.select().from(users)).toEqual([]);
    expect(await db.select().from(invoices)).toEqual([]);
    expect(await db.select().from(payments)).toEqual([]);
    expect(await db.select().from(fixtureInvoiceFiles)).toEqual([]);
    expect(await db.select().from(recipients)).toEqual([]);
    expect(await db.select().from(suppressions)).toEqual([]);
    expect(await db.select().from(retainedQueue)).toEqual([]);
  };
  const corrupted = new Map(files);
  const asset = assets[0]!;
  const changed = Buffer.from(asset.bytes);
  changed[changed.length - 1] ^= 1;
  corrupted.set(asset.path, { bytes: changed, sha256: asset.sha256 });
  await expect(
    rehearseSyntheticTransfer(env, snapshot, corrupted),
  ).rejects.toThrow("Synthetic source file hash mismatch");
  await expect(
    rehearseSyntheticTransfer(
      { ...env, APP_ENV: "production" },
      snapshot,
      files,
    ),
  ).rejects.toThrow("Isolated worker database required");
  const wrongQueue = structuredClone(snapshot);
  wrongQueue.whatsapp[0]!.queue[0]!.recipient_id = otherOwner.id;
  await expect(
    rehearseSyntheticTransfer(env, wrongQueue, files),
  ).rejects.toThrow("FIXTURE_QUEUE_SCOPE_MISMATCH");
  await empty();

  await db.execute(sql`create function public.synthetic_alter_invoice_amount() returns trigger language plpgsql as $$
    begin new.amount := new.amount + 0.01; return new; end $$`);
  try {
    await db.execute(sql`create trigger synthetic_alter_invoice_amount before insert on public.invoices
      for each row execute function public.synthetic_alter_invoice_amount()`);
    await expect(
      rehearseSyntheticTransfer(env, snapshot, files),
    ).rejects.toThrow("Snapshot reconciliation failed for invoices");
    await empty();
  } finally {
    await db.execute(
      sql`drop function public.synthetic_alter_invoice_amount() cascade`,
    );
  }

  const report = await rehearseSyntheticTransfer(env, snapshot, files);
  expect(report).toMatchObject({
    tables: {
      users: { count: 2 },
      workspaces: { count: 2 },
      identities: { count: 1, ids: [["google", "synthetic-google-subject"]] },
      customers: { count: 1, ids: [[customer.id]] },
      invoices: {
        count: 3,
        decimals: expect.arrayContaining([
          { id: [invoice.id], amounts: { amount, amountPaid: "0.00" } },
        ]),
      },
      payments: {
        count: 2,
        decimals: expect.arrayContaining([
          { id: [finalPayment.id], amounts: { amount: "0.01" } },
        ]),
      },
      reversals: {
        count: 1,
        decimals: [{ id: [reversalId], amounts: { amount: payment.amount } }],
      },
      reopeningProposals: { count: 1, ids: [[proposalId]] },
      sequences: { count: 1, ids: [[workspace.id, 2026]] },
      consent: { count: 1, ids: [[consentId]] },
      queue: {
        count: 2,
        ids: [
          [workspace.id, "inbound", "synthetic-terminal"],
          [workspace.id, "outbound", "synthetic-held"],
        ],
      },
      globalSuppressions: { count: 1 },
      workspaceSuppressions: { count: 1 },
      runnableInbox: { count: 0 },
      runnableOutbox: { count: 0 },
      deliveryReceipts: { count: 0 },
      reminderOccurrences: { count: 0 },
    },
    files: assets.map(({ id, invoiceId, path, sha256, bytes, extension }) => ({
      id,
      invoiceId,
      sourcePath: path,
      destinationPath: `${owner.id}/${invoiceId}.${extension}`,
      sourceSha256: sha256,
      destinationSha256: sha256,
      size: bytes.length,
    })),
    queue: { held: 1, terminal: 1 },
  });
  const [stored] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, invoice.id));
  expect(stored).toMatchObject({
    customerId: customer.id,
    amount,
    amountPaid: "0.00",
    lifecycleRiskVerified: false,
    automationVersion: 9007199254740993n,
  });
  expect(
    await db
      .select()
      .from(retainedQueue)
      .where(eq(retainedQueue.sourceId, "synthetic-held")),
  ).toMatchObject([
    {
      recipientId,
      sourceKey: "original-retry-key",
      sourceState: "unknown",
      attempts: 3,
      nextAttemptAt: future,
      disposition: "held",
    },
  ]);
  for (const file of assets) {
    const membership = { workspaceId: workspace.id, invoiceId: file.invoiceId };
    expect(
      await readFixtureInvoiceFile(env, { ...membership, userId: owner.id }),
    ).toMatchObject({
      id: file.id,
      bytes: file.bytes,
      sha256: file.sha256,
      mimeType: file.mimeType,
    });
    expect(
      await readFixtureInvoiceFile(env, {
        ...membership,
        userId: otherOwner.id,
      }),
    ).toBeNull();
  }
  await expect(rehearseSyntheticTransfer(env, snapshot, files)).rejects.toThrow(
    "Synthetic transfer destination must be empty",
  );
  expect(await db.select().from(invoices)).toHaveLength(3);
  expect(await db.select().from(fixtureInvoiceFiles)).toHaveLength(3);
}, 60_000);

function commandHarness(workspaceId: string, extra: WorkerEnv = {}) {
  const settings = {
    ...webhookEnv(workspaceId),
    NEWAPP_WORKER_INVOICE_ACTIONS: "true",
    ...extra,
  };
  const submit = async (message: Record<string, unknown>) => {
    expect(
      (
        await handleTestWhatsAppWebhook(
          callback({ messages: [message] }),
          settings,
        )
      ).status,
    ).toBe(200);
  };
  const run = async (
    message: Record<string, unknown>,
    outcome: "done" | "review" = "done",
  ) => {
    await submit(message);
    expect(await runWorker("inbound", settings)).toMatchObject({
      [outcome]: 1,
    });
    const [event] = await db
      .select()
      .from(inbox)
      .where(eq(inbox.workspaceId, workspaceId))
      .orderBy(desc(inbox.createdAt), desc(inbox.id))
      .limit(1);
    return event;
  };
  const text = (body: string, context?: string, from = fixturePhone) => ({
    ...incomingText(body, from),
    id: randomUUID(),
    ...(context ? { context: { id: context } } : {}),
  });
  const publish = async (event: typeof inbox.$inferSelect) => {
    await runWorker("outbound", settings, { fakeSend: true });
    const [job] = await db
      .select()
      .from(outbox)
      .where(eq(outbox.key, event.id));
    expect(job.state, job.errorCode ?? "delivery status").toBe("sent");
    return `fixture-wamid.${job.id}`;
  };
  return { settings, submit, run, text, publish };
}

it("confirms exact scoped existing-invoice actions and drops stale or foreign quotes", async () => {
  const scope = await seed();
  const other = await seed();
  await registerOwner(scope);
  await registerOwner(other);
  const { run, publish, settings, text, submit } = commandHarness(
    scope.workspaceId,
  );
  const foreign = commandHarness(other.workspaceId);
  const flagOff = commandHarness(scope.workspaceId, {
    NEWAPP_WORKER_INVOICE_ACTIONS: "false",
  });
  const number = scope.invoice.invoiceNumber;
  const current = async () =>
    (
      await db.select().from(invoices).where(eq(invoices.id, scope.invoice.id))
    )[0];
  const propose = async (body: string, context?: string) =>
    publish(await run(text(body, context)));
  expect(
    (await flagOff.run(text(`invoice status ${number}`), "review")).errorCode,
  ).toBe("UNSUPPORTED_EVENT");
  const status = await propose(`invoice status ${number}`);
  expect(
    (await foreign.run(text("status of this invoice", status), "review"))
      .errorCode,
  ).toBe("INVOICE_REFERENCE_UNAVAILABLE");
  const date = await propose(
    "set due date for this invoice to 2026-12-15",
    status,
  );
  expect((await current()).dueDate).toBe("2020-01-01");
  expect((await run(text("yes"), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_UNAVAILABLE",
  );
  await run(text("yes", date));
  expect(await current()).toMatchObject({
    dueDate: "2026-12-15",
    followupState: "paused",
    nextFollowUpAt: null,
  });
  expect(
    (await run(text("status of this invoice", status), "review")).errorCode,
  ).toBe("INVOICE_REFERENCE_UNAVAILABLE");
  const prior = await propose(`set total 125.10 INR for invoice ${number}`);
  const newer = await propose(`set total 125.11 INR for invoice ${number}`);
  expect((await run(text("yes", prior), "review")).errorCode).toBe(
    "INVOICE_PROPOSAL_CHANGED",
  );
  await run(text("cancel", newer));
  expect((await current()).amount).toBe("125.00");
  const changedProposal = await run(
    text(`set total 125.12 INR for invoice ${number}`),
  );
  const changedContext = await publish(changedProposal);
  await db
    .update(invoiceTurns)
    .set({ request: { action: "total", currency: "INR", amount: "999.00" } })
    .where(eq(invoiceTurns.eventId, changedProposal.id));
  expect((await run(text("yes", changedContext), "review")).errorCode).toBe(
    "INVOICE_PROPOSAL_CHANGED",
  );
  expect((await current()).amount).toBe("125.00");
  const total = await propose(`set total 125.10 INR for invoice ${number}`);
  await run(text("yes", total));
  const audits = await db
    .select()
    .from(invoiceCorrectionAudits)
    .where(eq(invoiceCorrectionAudits.invoiceId, scope.invoice.id))
    .orderBy(invoiceCorrectionAudits.createdAt);
  expect(audits).toMatchObject([
    {
      sourceKind: "whatsapp",
      beforeSnapshot: { due_date: "2020-01-01" },
      afterSnapshot: { due_date: "2026-12-15" },
    },
    {
      sourceKind: "whatsapp",
      beforeSnapshot: { amount: "125.00" },
      afterSnapshot: { amount: "125.10" },
    },
  ]);
  const pay = await propose(`record payment 0.01 INR for invoice ${number}`);
  const decision = text("yes", pay);
  await run(decision);
  await submit(decision);
  expect(await runWorker("inbound", settings)).toEqual({ status: "ok" });
  expect((await run(text("yes", pay), "review")).errorCode).toBe(
    "INVOICE_PROPOSAL_CHANGED",
  );
  const settle = await propose(`mark invoice ${number} paid`);
  await run(text("yes", settle));
  expect(await current()).toMatchObject({
    amountPaid: "125.10",
    financialStatus: "paid",
    followupState: "cancelled",
  });
  const reopening = await propose(`reopen invoice ${number}`);
  await run(text("yes", reopening));
  const [record] = await db
    .select()
    .from(invoiceReopeningProposals)
    .where(eq(invoiceReopeningProposals.invoiceId, scope.invoice.id));
  expect(record).toMatchObject({
    state: "confirmed",
    amount: "125.10",
    result: { cashRefund: false, paymentHistoryPreserved: true },
  });
  expect(
    (await db.select().from(paymentReversals))
      .map((r) => [r.proposalId, r.amount])
      .sort(),
  ).toEqual([
    [record.id, "0.01"],
    [record.id, "125.09"],
  ]);
  expect(await current()).toMatchObject({
    amountPaid: "0.00",
    followupState: "paused",
  });
  const deletion = await propose(`delete invoice ${number}`);
  expect((await run(text("yes", deletion), "review")).errorCode).toBe(
    "EXACT_CONFIRMATION_REQUIRED",
  );
  await run(text(`DELETE ${number}`, deletion));
  expect((await current()).deletedBy).toBe(scope.ownerId);
  const restoration = await propose(`restore invoice ${number}`);
  await run(text("yes", restoration));
  expect(await current()).toMatchObject({
    deletedAt: null,
    followupState: "paused",
  });
  expect(await db.select().from(payments)).toHaveLength(2);
  const pausedProposal = await propose(`pause reminders for invoice ${number}`);
  expect(
    (
      await run(
        {
          id: randomUUID(),
          from: fixturePhone.slice(1),
          type: "image",
          image: { id: "new-missing-fixture-photo", mime_type: "image/png" },
        },
        "review",
      )
    ).errorCode,
  ).toBe("FIXTURE_MEDIA_UNAVAILABLE");
  expect((await run(text("yes", pausedProposal), "review")).errorCode).toBe(
    "INVOICE_PROPOSAL_CHANGED",
  );
  expect(
    await db.select().from(invoices).where(eq(invoices.id, other.invoice.id)),
  ).toEqual([other.invoice]);
}, 30_000);

it("queues a reviewed reminder and records only receipt-bound customer responses", async () => {
  const scope = await seed();
  await registerOwner(scope);
  const customerPhone = "+12025550125";
  await db
    .update(customers)
    .set({ phone: customerPhone })
    .where(eq(customers.id, scope.customerId));
  await db
    .update(recipients)
    .set({ fixturePhone: customerPhone })
    .where(eq(recipients.id, scope.recipientId));
  await db.delete(reminders).where(eq(reminders.id, scope.occurrence.id));
  const { run, settings, text, publish } = commandHarness(scope.workspaceId);
  const number = scope.invoice.invoiceNumber;
  const preview = await run(text(`preview reminder for invoice ${number}`));
  expect(preview.replyText).toContain("INR 125.00");
  const approval = await publish(preview);
  expect(await db.select().from(reminders)).toEqual([]);
  await db
    .update(customers)
    .set({ name: "Different name" })
    .where(eq(customers.id, scope.customerId));
  expect((await run(text("yes", approval), "review")).errorCode).toBe(
    "REMINDER_APPROVAL_CHANGED",
  );
  await db
    .update(customers)
    .set({ name: "Synthetic recipient" })
    .where(eq(customers.id, scope.customerId));
  await run(text("yes", approval));
  expect(await runWorker("reminders", settings)).toMatchObject({ queued: 1 });
  await runWorker("outbound", settings, { fakeSend: true });
  const [delivery] = await db
    .select()
    .from(outbox)
    .where(eq(outbox.kind, "reminder"));
  expect(delivery.state).toBe("sent");
  const context = `fixture-wamid.${delivery.id}`;
  expect(
    (
      await run(
        text("I paid", `fixture-wamid.${randomUUID()}`, customerPhone),
        "review",
      )
    ).errorCode,
  ).toBe("REMINDER_REPLY_UNPROVEN");
  const status = await run(
    text("status of this invoice", context, customerPhone),
  );
  expect(status.replyText).toContain("Total INR 125.00");
  const report = await run(text("I paid", context, customerPhone));
  expect(report.replyText).toContain("recorded for review");
  const repeat = await run(text("I paid", context, customerPhone));
  expect(repeat.replyText).toBeNull();
  await run(text("I need more time", context, customerPhone));
  const responses = (
    await db
      .select()
      .from(invoiceTurns)
      .where(eq(invoiceTurns.subject, "reminder_reply"))
  )
    .map((row) => row.report)
    .sort();
  expect(responses).toEqual(["need_more_time", "reported_paid"]);
  expect(await db.select().from(payments)).toEqual([]);
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, scope.invoice.id));
  expect(invoice.amountPaid).toBe(scope.invoice.amountPaid);
  await run(text("STOP", context, customerPhone));
  expect(
    (
      await run(
        text("status of this invoice", context, customerPhone),
        "review",
      )
    ).errorCode,
  ).toBe("CONSENT_REVOKED");
}, 30_000);

it("writes a verified original through the private bucket SDK and fences the accounting handoff", async () => {
  const scope = await seed();
  const recipientId = await registerOwner(scope);
  const bytes = await readFile(
    new URL("../fixtures/smart-gst-invoice.png", import.meta.url),
  );
  const binding = {
    workspaceId: scope.workspaceId,
    accountId: "1234567890",
    epochId: randomUUID(),
    region: "in",
  };
  const { run, settings, text, publish } = commandHarness(scope.workspaceId, {
    NEWAPP_WORKER_INVOICE_SAVE: "true",
    NEWAPP_WORKER_PRIVATE_BUCKET: "true",
    NEWAPP_WORKER_ACCOUNTING: "true",
    NEWAPP_WORKER_ACCOUNTING_BINDING: JSON.stringify(binding),
  });
  await db.insert(mediaFixtures).values({
    workspaceId: scope.workspaceId,
    recipientId,
    mediaId: "storage-fixture",
    mimeType: "image/png",
    bytes,
  });
  await run({
    id: randomUUID(),
    from: fixturePhone.slice(1),
    type: "image",
    image: { id: "storage-fixture", mime_type: "image/png" },
  });
  await run(text("Issued by me"));
  const corrected = await run(text("set due date to 2026-12-15"));
  const approved = corrected.invoiceReview!.invoice;
  await db.insert(customers).values({
    workspaceId: scope.workspaceId,
    name: String(approved.clientName),
    email:
      typeof approved.clientEmail === "string" ? approved.clientEmail : null,
    phone:
      typeof approved.clientPhone === "string" ? approved.clientPhone : null,
  });
  await run(text("yes", await publish(corrected)));
  const [confirmation] = await db.select().from(reviewConfirmations);
  const invoiceId = confirmation.savedInvoiceId!;
  const path = `${scope.ownerId}/${invoiceId}.png`;
  const [pending] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, invoiceId));
  expect(pending).toMatchObject({
    status: "pending_upload",
    filePath: null,
    amount: "4490.00",
  });
  expect(
    await readFixtureInvoiceFile(settings, {
      userId: scope.ownerId,
      workspaceId: scope.workspaceId,
      invoiceId,
    }),
  ).toBeNull();
  const number = String(approved.invoiceNumber);
  expect(
    (
      await run(
        text(`prepare accounting export for invoice ${number}`),
        "review",
      )
    ).errorCode,
  ).toBe("ACCOUNTING_APPROVAL_UNAVAILABLE");

  const records: { method: string; url: string; upsert: string | undefined }[] =
    [];
  let stored: Buffer | null = null;
  let firstRead = true;
  const server = createHttpServer(async (request, response) => {
    records.push({
      method: request.method!,
      url: request.url!,
      upsert: String(request.headers["x-upsert"] ?? ""),
    });
    const json = (status: number, data: object) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    };
    if (
      request.headers.authorization !== "Bearer synthetic-worker-storage-token"
    )
      return json(401, { message: "Invalid fixture key" });
    if (request.url === "/storage/v1/bucket/invoices")
      return json(200, { id: "invoices", name: "invoices", public: false });
    if (!request.url?.endsWith(`/invoices/${path}`))
      return json(404, { message: "Unknown fixture object" });
    if (request.method === "POST") {
      if (stored)
        return json(409, {
          statusCode: "409",
          error: "Duplicate",
          message: "Object exists",
        });
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      stored = Buffer.concat(chunks);
      return json(200, { Key: `invoices/${path}` });
    }
    if (firstRead) {
      firstRead = false;
      return json(503, { message: "Synthetic read interruption" });
    }
    if (!stored) return json(404, { message: "Unknown fixture object" });
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(stored);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing synthetic bucket address");
  const storageSettings = {
    ...settings,
    NEWAPP_WORKER_STORAGE_FIXTURE_URL: `http://127.0.0.1:${address.port}`,
  };
  const effect = async (kind: "accounting" | "private_bucket") =>
    (
      await db
        .select()
        .from(invoiceEffects)
        .where(
          and(
            eq(invoiceEffects.invoiceId, invoiceId),
            eq(invoiceEffects.kind, kind),
          ),
        )
    )[0];
  try {
    expect(await runWorker("scheduler", storageSettings)).toMatchObject({
      mode: "dry-run",
    });
    expect(records).toEqual([]);
    expect(
      await runWorker("scheduler", storageSettings, { fakeSend: true }),
    ).toMatchObject({ privateFiles: { retry: 1 } });
    expect(await effect("private_bucket")).toMatchObject({
      state: "pending",
      attempts: 1,
    });
    expect(stored).toEqual(bytes);
    await db
      .update(invoiceEffects)
      .set({ availableAt: past })
      .where(eq(invoiceEffects.id, (await effect("private_bucket")).id));
    expect(
      await runWorker("scheduler", storageSettings, { fakeSend: true }),
    ).toMatchObject({ privateFiles: { done: 1 } });
    expect(
      records.filter((r) => r.method === "POST").map((r) => r.upsert),
    ).toEqual(["false", "false"]);
    expect(
      (await db.select().from(invoices).where(eq(invoices.id, invoiceId)))[0],
    ).toMatchObject({ status: "uploaded", filePath: path, amount: "4490.00" });
    expect(await effect("accounting")).toMatchObject({
      state: "awaiting_approval",
      accountingBinding: binding,
    });
    const stage = await publish(
      await run(text(`prepare accounting export for invoice ${number}`)),
    );
    const approvedEvent = await run(text("yes", stage));
    expect(await effect("accounting")).toMatchObject({
      state: "pending",
      approvedEventId: approvedEvent.id,
    });
    const runNewZohoExportProtocol = vi.fn(async () => null);
    const accounting = { runNewZohoExportProtocol };
    await setFixtureDeliveryPaused(settings, true);
    expect(
      await runWorker("scheduler", storageSettings, {
        fakeSend: true,
        accounting,
      }),
    ).toMatchObject({ status: "paused" });
    expect(runNewZohoExportProtocol).not.toHaveBeenCalled();
    await setFixtureDeliveryPaused(settings, false);
    expect(
      await runWorker("scheduler", storageSettings, {
        fakeSend: true,
        accounting,
      }),
    ).toMatchObject({ accounting: { review: 1 } });
    // The existing provider uses one total line and cannot preserve this GST
    // document's printed tax and item amounts. It must see no call at all.
    expect(runNewZohoExportProtocol).not.toHaveBeenCalled();
    expect(await effect("accounting")).toMatchObject({
      state: "review",
      errorCode: "ACCOUNTING_HANDOFF_UNVERIFIED",
      attempts: 1,
    });
    await runWorker("scheduler", storageSettings, {
      fakeSend: true,
      accounting,
    });
    expect(runNewZohoExportProtocol).not.toHaveBeenCalled();
    expect(
      (await db.select().from(invoices).where(eq(invoices.id, invoiceId)))[0],
    ).toMatchObject({
      externalInvoiceId: null,
      financialStatus: "draft",
      followupState: "paused",
    });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 60_000);

it("saves a confirmed photo once with exact amounts, a scoped customer and private original", async () => {
  const scope = await seed();
  const other = await seed();
  const recipientId = await registerOwner(scope);
  const settings = {
    ...webhookEnv(scope.workspaceId),
    NEWAPP_WORKER_INVOICE_SAVE: "true",
  };
  const mediaId = "fixture-save-original";
  const originalFileName = "synthetic-gst.png";
  const bytes = await readFile(
    new URL("../fixtures/smart-gst-invoice.png", import.meta.url),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await db.insert(mediaFixtures).values({
    workspaceId: scope.workspaceId,
    recipientId,
    mediaId,
    mimeType: "image/png",
    originalFileName,
    bytes,
  });
  const submit = async (message: Record<string, unknown>) => {
    expect(
      (
        await handleTestWhatsAppWebhook(
          callback({ messages: [message] }),
          settings,
        )
      ).status,
    ).toBe(200);
  };
  const send = async (message: { id: string }, outcome: "done" | "review") => {
    await submit(message);
    expect(await runWorker("inbound", settings)).toMatchObject({
      [outcome]: 1,
    });
    const [turn] = await db
      .select()
      .from(inbox)
      .where(eq(inbox.recipientId, recipientId))
      .orderBy(desc(inbox.createdAt))
      .limit(1);
    return turn;
  };
  const publish = async (id: string) => {
    expect(
      await runWorker("outbound", settings, { fakeSend: true }),
    ).toMatchObject({ sent: 1 });
    const [job] = await db.select().from(outbox).where(eq(outbox.key, id));
    return `fixture-wamid.${job.id}`;
  };
  const photoInput = {
    id: randomUUID(),
    from: fixturePhone.slice(1),
    type: "image",
    image: { id: mediaId, mime_type: "image/png" },
  };
  const photo = await send(photoInput, "done");
  await publish(photo.id);
  const issued = await send(
    { ...incomingText("Issued by me"), id: randomUUID() },
    "done",
  );
  const approvedId = await publish(issued.id);
  const token = issued.replyButtons?.find(
    (button) => button.title === "Confirm",
  );
  expect(token).toBeDefined();
  expect(issued.invoiceReview?.fixtureDocument).toMatchObject({
    sha256,
    size: bytes.length,
    originalFileName,
  });
  const confirm = () => ({
    id: randomUUID(),
    from: fixturePhone.slice(1),
    type: "interactive",
    context: { id: approvedId },
    interactive: {
      type: "list_reply",
      list_reply: { id: token!.id, title: "Confirm" },
    },
  });

  const approved = issued.invoiceReview!.invoice;
  const details = {
    name: String(approved.clientName),
    email:
      typeof approved.clientEmail === "string" ? approved.clientEmail : null,
    phone:
      typeof approved.clientPhone === "string" ? approved.clientPhone : null,
  };
  await db
    .insert(customers)
    .values({ workspaceId: other.workspaceId, ...details });
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_CUSTOMER_UNRESOLVED",
  );
  const [right] = await db
    .insert(customers)
    .values({ workspaceId: scope.workspaceId, ...details })
    .returning();
  const [ambiguous] = await db
    .insert(customers)
    .values({ workspaceId: scope.workspaceId, ...details })
    .returning();
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_CUSTOMER_UNRESOLVED",
  );
  await db.delete(customers).where(eq(customers.id, ambiguous.id));
  await db
    .update(customers)
    .set({
      externalProvider: "zoho_books",
      externalCustomerId: "synthetic-contact",
    })
    .where(eq(customers.id, right.id));
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_ACCOUNTING_REVIEW",
  );
  await db
    .update(customers)
    .set({ externalProvider: null, externalCustomerId: null })
    .where(eq(customers.id, right.id));

  const [duplicate] = await db
    .insert(invoices)
    .values({
      workspaceId: scope.workspaceId,
      ownerId: scope.ownerId,
      customerId: right.id,
      invoiceNumber: "Other canonical number",
      amount: "4490.00",
      currency: "INR",
      metadata: { source_invoice_number: approved.invoiceNumber },
    })
    .returning({ id: invoices.id });
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_ALREADY_EXISTS",
  );
  await db.delete(invoices).where(eq(invoices.id, duplicate.id));

  await db
    .update(mediaFixtures)
    .set({ bytes: Buffer.concat([bytes, Buffer.from("changed")]) })
    .where(eq(mediaFixtures.mediaId, mediaId));
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_FILE_UNVERIFIED",
  );
  await db
    .update(mediaFixtures)
    .set({ bytes })
    .where(eq(mediaFixtures.mediaId, mediaId));
  await db
    .update(privacyFixtures)
    .set({
      snapshot: {
        terms: ["number:4490"],
        localTerms: [],
        values: [],
        identifiers: [],
      },
    })
    .where(eq(privacyFixtures.recipientId, recipientId));
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_SAVE_PRIVACY_UNVERIFIED",
  );
  await db
    .update(privacyFixtures)
    .set({
      snapshot: { terms: [], localTerms: [], values: [], identifiers: [] },
    })
    .where(eq(privacyFixtures.recipientId, recipientId));

  const final = confirm();
  await db.execute(
    sql`alter table worker_fixture.invoice_files add constraint synthetic_reject_save check (false) not valid`,
  );
  try {
    await submit(final);
    await expect(runWorker("inbound", settings)).rejects.toThrow(
      "WORKER_TICK_FAILED",
    );
    expect(await db.select().from(reviewConfirmations)).toEqual([]);
    expect(await db.select().from(fixtureInvoiceFiles)).toEqual([]);
    expect(await db.select().from(invoices)).toHaveLength(2);
  } finally {
    await db.execute(
      sql`alter table worker_fixture.invoice_files drop constraint synthetic_reject_save`,
    );
  }
  const saved = await send(final, "done");
  expect(saved.replyText).toBe("Invoice saved in the test workspace.");
  await publish(saved.id);
  await submit(final);
  expect(await runWorker("inbound", settings)).toEqual({ status: "ok" });
  expect((await send(confirm(), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_CLOSED",
  );
  const [confirmation] = await db.select().from(reviewConfirmations);
  expect(confirmation).toMatchObject({
    sourceId: photo.id,
    approvedReviewId: issued.id,
    confirmationEventId: saved.id,
    evidence: {
      fixtureDocument: { sha256 },
      printedEvidence: { total: { value: 4490 } },
      ownerProvidedFacts: { direction: { value: "receivable" } },
    },
  });
  const invoiceId = confirmation.savedInvoiceId!;
  const [stored] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, invoiceId));
  expect(stored).toMatchObject({
    workspaceId: scope.workspaceId,
    ownerId: scope.ownerId,
    customerId: right.id,
    invoiceNumber: approved.invoiceNumber,
    issueDate: approved.invoiceDate,
    dueDate: approved.dueDate,
    amount: "4490.00",
    amountPaid: "0.00",
    currency: "INR",
    financialStatus: "draft",
    followupState: "paused",
    nextFollowUpAt: null,
    status: "uploaded",
    filePath: `${scope.ownerId}/${invoiceId}.png`,
    originalFileName,
    metadata: {
      invoice_direction: "receivable",
      printed_invoice_number: approved.invoiceNumber,
      subtotal: 3805,
      tax: 684.9,
      line_items: [{ amount: 2535 }, { amount: 1270 }],
    },
  });
  expect(stored.metadata).not.toHaveProperty("fixtureDocument");
  expect(
    await readFixtureInvoiceFile(settings, {
      userId: scope.ownerId,
      workspaceId: scope.workspaceId,
      invoiceId,
    }),
  ).toMatchObject({ bytes, sha256, originalFileName, path: stored.filePath });
  expect(
    await readFixtureInvoiceFile(settings, {
      userId: other.ownerId,
      workspaceId: scope.workspaceId,
      invoiceId,
    }),
  ).toBeNull();
  expect(
    await readFixtureInvoiceFile(settings, {
      userId: other.ownerId,
      workspaceId: other.workspaceId,
      invoiceId,
    }),
  ).toBeNull();
  expect(await db.select().from(payments)).toEqual([]);
  expect(await db.select().from(reminders)).toHaveLength(2);
  expect(await db.select().from(invoices)).toHaveLength(3);
  expect(
    await db.select().from(invoices).where(eq(invoices.id, scope.invoice.id)),
  ).toEqual([scope.invoice]);
}, 60_000);

it("keeps review choices behind the fixture owner binding and recipient scope", async () => {
  const first = await seed();
  const other = await seed();
  const firstOwner = await registerOwner(first);
  await db
    .update(recipients)
    .set({ fixturePhone })
    .where(eq(recipients.id, other.recipientId));
  // A retained review in a different workspace with the same sender phone
  // cannot supply a draft. Use a processed fixture event to seed its scope.
  await db.insert(inbox).values({
    workspaceId: first.workspaceId,
    recipientId: firstOwner,
    key: randomUUID(),
    kind: "invoice_review",
    state: "done",
    mediaId: "fixture-a",
    mediaType: "image/png",
    reviewExpiresAt: future,
    invoiceReview: {
      type: "invoice_review_draft",
      extractionRoute: "offline",
      sourceMessageId: randomUUID(),
      stage: "incomplete",
      invoice: { direction: "uncertain" },
    },
  });
  const supplier = { messages: [incomingText("Received from a supplier")] };
  const settings = webhookEnv(other.workspaceId);
  expect(
    (await handleTestWhatsAppWebhook(callback(supplier), settings)).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({ review: 1 });
  const undesignated = {
    ...supplier.messages[0],
    id: "wamid.fixture-other-owner",
  };
  await db
    .update(recipients)
    .set({ fixturePhone: null })
    .where(eq(recipients.id, other.recipientId));
  await registerOwner(other);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [undesignated] }),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({ review: 1 });
  const isolated = await db
    .select()
    .from(inbox)
    .where(eq(inbox.workspaceId, other.workspaceId))
    .orderBy(inbox.createdAt);
  expect(isolated).toMatchObject([
    {
      kind: "unsupported",
      errorCode: "UNSUPPORTED_EVENT",
      invoiceReview: null,
    },
    {
      kind: "review_choice",
      errorCode: "FIXTURE_REVIEW_UNAVAILABLE",
      invoiceReview: null,
    },
  ]);
  expect(await db.select().from(outbox)).toEqual([]);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(supplier),
        webhookEnv(first.workspaceId),
      )
    ).status,
  ).toBe(200);
  expect(await runWorker("inbound", env)).toMatchObject({ done: 1 });
  const [cancelled] = await db
    .select()
    .from(inbox)
    .where(eq(inbox.workspaceId, first.workspaceId))
    .orderBy(sql`${inbox.createdAt} desc`);
  expect(cancelled).toMatchObject({
    invoiceReview: { stage: "canceled" },
    replyText:
      "This review is for issued invoices. Nothing was saved for the supplier invoice.",
  });
  expect(await db.select().from(outbox)).toMatchObject([
    { workspaceId: first.workspaceId, recipientId: firstOwner },
  ]);
});

it("binds signed review buttons, exact corrections and one confirmation to the current delivered draft", async () => {
  const scope = await seed();
  const recipientId = await registerOwner(scope);
  const settings = webhookEnv(scope.workspaceId);
  const mediaId = "fixture-signed-review";
  await db.insert(mediaFixtures).values({
    workspaceId: scope.workspaceId,
    recipientId,
    mediaId,
    mimeType: "image/png",
    bytes: await readFile(
      new URL("../fixtures/smart-gst-invoice.png", import.meta.url),
    ),
  });
  const send = async (
    message: Record<string, unknown>,
    outcome: "done" | "review",
  ) => {
    expect(
      (
        await handleTestWhatsAppWebhook(
          callback({ messages: [message] }),
          settings,
        )
      ).status,
    ).toBe(200);
    expect(await runWorker("inbound", settings)).toMatchObject({
      [outcome]: 1,
    });
    const [turn] = await db
      .select()
      .from(inbox)
      .where(eq(inbox.recipientId, recipientId))
      .orderBy(desc(inbox.createdAt))
      .limit(1);
    return turn;
  };
  const publish = async (turnId: string) => {
    await runWorker("outbound", settings, { fakeSend: true });
    const [job] = await db.select().from(outbox).where(eq(outbox.key, turnId));
    expect(job.state).toBe("sent");
    return `fixture-wamid.${job.id}`;
  };
  const token = (turn: typeof inbox.$inferSelect, title: string) => {
    const found = turn.replyButtons?.find((button) => button.title === title);
    expect(found, title).toBeDefined();
    return found!.id;
  };
  const button = (id: string, context?: string) => ({
    id: randomUUID(),
    from: fixturePhone.slice(1),
    type: "interactive",
    ...(context ? { context: { id: context } } : {}),
    interactive: {
      type: "list_reply",
      list_reply: { id, title: "Untrusted display title" },
    },
  });
  const text = (body: string, context?: string) => ({
    ...incomingText(body),
    id: randomUUID(),
    ...(context ? { context: { id: context } } : {}),
  });
  const photo = await send(
    {
      id: randomUUID(),
      from: fixturePhone.slice(1),
      type: "image",
      image: { id: mediaId, mime_type: "image/png" },
    },
    "done",
  );
  expect(photo.replyButtons?.map((choice) => choice.title)).not.toContain(
    "Confirm",
  );
  const issuedToken = token(photo, "Issued by me");
  expect((await send(button(issuedToken), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_CHOICE_INVALID",
  );
  const photoReceipt = await publish(photo.id);
  expect(
    (
      await send(
        button(
          issuedToken.slice(0, -1) + (issuedToken.endsWith("A") ? "B" : "A"),
          photoReceipt,
        ),
        "review",
      )
    ).errorCode,
  ).toBe("FIXTURE_REVIEW_CHOICE_INVALID");
  const issued = await send(button(issuedToken, photoReceipt), "done");
  expect(issued.replyText).not.toContain("Did you issue this invoice");
  const issuedReceipt = await publish(issued.id);
  const staleConfirm = token(issued, "Confirm");

  const prompt = await send(
    button(token(issued, "Edit amount"), issuedReceipt),
    "done",
  );
  expect(prompt).toMatchObject({
    promptForReviewId: issued.id,
    invoiceReview: null,
  });
  const promptReceipt = await publish(prompt.id);
  expect(
    (await send(text("set total to 684,90 INR", promptReceipt), "review"))
      .errorCode,
  ).toBe("FIXTURE_CORRECTION_INVALID");
  expect(
    (await send(text("set due date to 2026-02-31", promptReceipt), "review"))
      .errorCode,
  ).toBe("FIXTURE_CORRECTION_INVALID");
  const corrected = await send(
    text("set total to 4,489.90 INR", promptReceipt),
    "done",
  );
  expect(corrected.invoiceReview).toMatchObject({
    invoice: {
      total: 4489.9,
      tax: 684.9,
      currency: "INR",
      lineItems: [{ amount: 2535 }, { amount: 1270 }],
    },
    printedEvidence: { total: { value: 4490 } },
    ownerProvidedFacts: {
      total: { value: 4489.9, sourceMessageId: corrected.id },
    },
  });
  const correctedReceipt = await publish(corrected.id);
  expect((await send(text("yes"), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_CONTEXT_REQUIRED",
  );
  expect((await send(text("yes", issuedReceipt), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_CONTEXT_REQUIRED",
  );
  expect(
    (await send(button(staleConfirm, issuedReceipt), "review")).errorCode,
  ).toBe("FIXTURE_REVIEW_CHOICE_INVALID");
  expect(await db.select().from(reviewConfirmations)).toEqual([]);

  const confirm = button(token(corrected, "Confirm"), correctedReceipt);
  const confirmed = await send(confirm, "done");
  expect(confirmed.replyText).toBe(
    "Invoice confirmation recorded in the test ledger.",
  );
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [confirm] }),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toEqual({ status: "ok" });
  expect((await send(text("yes", correctedReceipt), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_CLOSED",
  );
  expect(await db.select().from(reviewConfirmations)).toMatchObject([
    {
      sourceId: photo.id,
      approvedReviewId: corrected.id,
      confirmationEventId: confirmed.id,
      invoice: corrected.invoiceReview?.invoice,
    },
  ]);
  expect(await db.select().from(invoices)).toEqual([scope.invoice]);

  const nextPhoto = await send(
    {
      id: randomUUID(),
      from: fixturePhone.slice(1),
      type: "image",
      image: { id: mediaId, mime_type: "image/png" },
    },
    "done",
  );
  const newReceipt = await publish(nextPhoto.id);
  expect((await send(text("yes", newReceipt), "review")).errorCode).toBe(
    "FIXTURE_REVIEW_INCOMPLETE",
  );
  const nextDirection = await send(text("Issued by me"), "done");
  const nextReceipt = await publish(nextDirection.id);
  const queuedConfirmation = text("yes", nextReceipt);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback({ messages: [queuedConfirmation] }),
        settings,
      )
    ).status,
  ).toBe(200);
  await db
    .update(workspaceMembers)
    .set({ role: "member" })
    .where(eq(workspaceMembers.workspaceId, scope.workspaceId));
  expect(await runWorker("inbound", settings)).toMatchObject({ review: 1 });
  expect(await db.select().from(reviewConfirmations)).toHaveLength(1);
  await db
    .update(workspaceMembers)
    .set({ role: "owner" })
    .where(eq(workspaceMembers.workspaceId, scope.workspaceId));
  const typedConfirmation = await send(text("yes", nextReceipt), "done");
  expect(
    await db
      .select()
      .from(reviewConfirmations)
      .where(eq(reviewConfirmations.sourceId, nextPhoto.id)),
  ).toMatchObject([
    {
      approvedReviewId: nextDirection.id,
      confirmationEventId: typedConfirmation.id,
    },
  ]);
  expect(await db.select().from(invoices)).toEqual([scope.invoice]);
}, 60_000);

it("gives customers scoped exact invoice status and rechecks ownership and evidence before fake dispatch", async () => {
  const scope = await seed();
  const foreign = await seed();
  await db
    .update(recipients)
    .set({ fixturePhone })
    .where(eq(recipients.id, scope.recipientId));
  const settings = webhookEnv(scope.workspaceId);
  const messages = [
    incomingText(`invoice status ${scope.invoice.invoiceNumber}`),
    {
      ...incomingText(`invoice status ${foreign.invoice.invoiceNumber}`),
      id: randomUUID(),
    },
    { ...incomingText("set total to 5.00 INR"), id: randomUUID() },
    { ...incomingText("confirm"), id: randomUUID() },
    {
      id: randomUUID(),
      from: fixturePhone.slice(1),
      type: "interactive",
      interactive: {
        type: "button_reply",
        button_reply: { id: "oab1.fixture", title: "Confirm" },
      },
    },
  ];
  expect(
    (await handleTestWhatsAppWebhook(callback({ messages }), settings)).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({
    done: 2,
    review: 3,
  });
  const replies = await db
    .select()
    .from(inbox)
    .where(eq(inbox.kind, "customer_status"))
    .orderBy(inbox.createdAt);
  expect(replies[0].replyText).toContain("Total INR 125.00.");
  expect(replies[1].replyText).toBe(
    "I couldn’t find that invoice in this WhatsApp account.",
  );
  expect(await db.select().from(reviewConfirmations)).toEqual([]);
  const [replacement] = await db
    .insert(customers)
    .values({
      workspaceId: scope.workspaceId,
      name: "Different fixture customer",
    })
    .returning();
  await db
    .update(invoices)
    .set({ customerId: replacement.id })
    .where(eq(invoices.id, scope.invoice.id));
  expect(
    await runWorker("outbound", settings, { fakeSend: true }),
  ).toMatchObject({ sent: 1, blocked: 1 });
  expect(
    await db
      .select()
      .from(outbox)
      .where(and(eq(outbox.key, replies[0].id), eq(outbox.state, "blocked"))),
  ).toMatchObject([{ errorCode: "CUSTOMER_INVOICE_CHANGED" }]);
});

it("reuses an outbound key, never mutates data during dry run, and claims only one send concurrently", async () => {
  const { workspaceId, recipientId } = await seed();
  const key = randomUUID();
  const id = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key }),
  );
  expect(
    await db.transaction((tx) =>
      stageTestReply(tx, { workspaceId, recipientId, key }),
    ),
  ).toBe(id);
  expect(await runWorker("outbound", env)).toEqual({
    status: "ok",
    mode: "dry-run",
    candidates: 1,
  });
  expect(await db.select().from(receipts)).toEqual([]);
  expect((await db.select().from(outbox))[0]).toMatchObject({
    state: "queued",
    attempts: 0,
  });
  const outcomes = await Promise.all([
    runWorker("outbound", env, { fakeSend: true }),
    runWorker("outbound", env, { fakeSend: true }),
  ]);
  expect(outcomes).toContainEqual({ status: "ok", mode: "fake-send", sent: 1 });
  expect(outcomes).toContainEqual({ status: "ok", mode: "fake-send" });
  expect(await db.select().from(receipts)).toMatchObject([{ outboxId: id }]);
  expect(await db.select().from(outbox)).toMatchObject([
    { state: "sent", attempts: 1 },
  ]);
});

it("uses the database revision as a claim fence and rehearses scheduler pause and recovery", async () => {
  const { workspaceId, recipientId, invoice } = await seed();
  const key = randomUUID();
  const jobId = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key }),
  );
  await db.transaction((tx) =>
    enqueueInbound(tx, {
      workspaceId,
      recipientId,
      key: randomUUID(),
      kind: "ping",
    }),
  );
  const [installed] = await db.select().from(deliveryControl);
  expect(installed.admissionRevision).toBe(expectedAdmissionRevision);
  await db.update(deliveryControl).set({ admissionRevision: "0".repeat(64) });
  try {
    for (const name of [
      "scheduler",
      "inbound",
      "reminders",
      "outbound",
    ] as const) {
      expect(await runWorker(name, env, { fakeSend: true })).toEqual({
        status: "unavailable",
        reason: "ADMISSION_REVISION_MISMATCH",
      });
    }
    expect(await db.select().from(outbox)).toMatchObject([
      { id: jobId, state: "queued", attempts: 0 },
    ]);
    expect(await db.select().from(receipts)).toEqual([]);
    expect(await setFixtureDeliveryPaused(env, true)).toEqual({ paused: true });
    await expect(setFixtureDeliveryPaused(env, false)).rejects.toThrow(
      "ADMISSION_REVISION_MISMATCH",
    );
    await db
      .update(deliveryControl)
      .set({ admissionRevision: expectedAdmissionRevision });
    expect(await runWorker("scheduler", env)).toEqual({
      status: "ok",
      mode: "dry-run",
      inbound: 1,
      reminders: 1,
      outbound: 1,
    });
    expect(await runWorker("scheduler", env, { fakeSend: true })).toEqual({
      status: "paused",
      reason: "DELIVERY_PAUSED",
    });
    await setFixtureDeliveryPaused(env, false);
    const claim = await reserveFixtureHandoff(db);
    expect(claim?.id).toBe(jobId);
    await setFixtureDeliveryPaused(env, true);
    await expect(dispatchFixtureHandoff(db, claim!)).rejects.toThrow(
      "DELIVERY_PAUSED",
    );
    expect(await db.select().from(receipts)).toEqual([]);
    await db
      .update(outbox)
      .set({ leaseUntil: past })
      .where(eq(outbox.id, jobId));
    await setFixtureDeliveryPaused(env, false);
    expect(await runWorker("scheduler", env, { fakeSend: true })).toMatchObject(
      {
        inbound: { done: 1 },
        reminders: { queued: 1 },
        outbound: { quarantined: 1, sent: 1 },
      },
    );
    expect(
      await db.select().from(outbox).where(eq(outbox.id, jobId)),
    ).toMatchObject([
      {
        state: "quarantined",
        errorCode: "HANDOFF_EXPIRED",
        leaseToken: null,
        attempts: 1,
      },
    ]);
    expect(await dispatchFixtureHandoff(db, claim!)).toBe("idle");
    expect(await db.select().from(invoices)).toEqual([invoice]);
  } finally {
    await db
      .update(deliveryControl)
      .set({ admissionRevision: expectedAdmissionRevision, paused: false });
  }
});

it("reconciles a lost acknowledgment only against the same scoped fake acceptance and applies callbacks monotonically", async () => {
  const { workspaceId, recipientId } = await seed();
  const other = await seed();
  const settings = webhookEnv(workspaceId);
  const id = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key: randomUUID() }),
  );
  expect(
    await dispatchOne(db, async (tx, job, frame) => {
      await recordFakeReceipt(tx, job, frame);
      throw new TransportError("FAKE_ACK_LOST");
    }),
  ).toBe("quarantined");
  const [quarantined] = await db.select().from(outbox).where(eq(outbox.id, id));
  expect(quarantined).toMatchObject({
    errorCode: "FAKE_ACK_LOST",
    attempts: 1,
    state: "quarantined",
  });
  expect(await db.select().from(receipts)).toMatchObject([
    {
      outboxId: id,
      frameDigest: frameDigest(quarantined.frame!),
      deliveryStatus: null,
    },
  ]);
  expect(await dispatchOne(db)).toBe("idle");

  const status = (jobId: string, value: string) => ({
    statuses: [
      {
        id: `fixture-wamid.${jobId}`,
        recipient_id: fixturePhone.slice(1),
        status: value,
      },
    ],
  });
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(status(id, "read")),
        webhookEnv(other.workspaceId),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(status(id, "read"), { signed: false }),
        settings,
      )
    ).status,
  ).toBe(403);
  expect(
    await db.select().from(inbox).where(eq(inbox.kind, "delivery_observed")),
  ).toEqual([]);

  await setFixtureDeliveryPaused(env, true);
  try {
    for (const observed of ["sent", "failed", "read", "delivered", "read"]) {
      expect(
        (
          await handleTestWhatsAppWebhook(
            callback(status(id, observed)),
            settings,
          )
        ).status,
      ).toBe(200);
      await runWorker("inbound", settings);
      if (observed === "failed") {
        expect(
          (await db.select().from(outbox).where(eq(outbox.id, id)))[0].state,
        ).toBe("failed");
      }
    }
  } finally {
    await setFixtureDeliveryPaused(env, false);
  }
  expect(await db.select().from(receipts)).toMatchObject([
    { outboxId: id, deliveryStatus: "read", observedAt: expect.any(Date) },
  ]);
  expect(await db.select().from(outbox).where(eq(outbox.id, id))).toMatchObject(
    [{ attempts: 1, state: "sent", errorCode: null }],
  );
  expect(
    await db.select().from(inbox).where(eq(inbox.kind, "delivery_observed")),
  ).toHaveLength(4);

  const unproven = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key: randomUUID() }),
  );
  expect(
    await dispatchOne(db, async () => {
      throw new TransportError("FAKE_ACK_LOST");
    }),
  ).toBe("quarantined");
  expect(
    (
      await handleTestWhatsAppWebhook(
        callback(status(unproven, "delivered")),
        settings,
      )
    ).status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({ review: 1 });
  expect(
    await db.select().from(outbox).where(eq(outbox.id, unproven)),
  ).toMatchObject([{ state: "quarantined", attempts: 1 }]);
  expect(await db.select().from(receipts)).toHaveLength(1);
});

it("uses the service window, frozen bytes and the production privacy matcher at fake dispatch", async () => {
  const { workspaceId, recipientId, invoice } = await seed();
  const settings = webhookEnv(workspaceId);
  const old = {
    ...incomingText(`invoice status ${invoice.invoiceNumber}`),
    timestamp: String(Math.trunc(past.getTime() / 1000)),
  };
  expect(
    (await handleTestWhatsAppWebhook(callback({ messages: [old] }), settings))
      .status,
  ).toBe(200);
  expect(await runWorker("inbound", settings)).toMatchObject({ done: 1 });
  expect(await dispatchOne(db)).toBe("blocked");
  expect(await db.select().from(outbox)).toMatchObject([
    { errorCode: "SERVICE_WINDOW_CLOSED" },
  ]);
  const scope = { workspaceId, recipientId, key: randomUUID() };
  const changed = await db.transaction((tx) => stageTestReply(tx, scope));
  await db
    .update(inbox)
    .set({ replyText: "An unapproved edit." })
    .where(eq(inbox.id, scope.key));
  await expect(db.transaction((tx) => enqueueReply(tx, scope))).rejects.toThrow(
    "OUTBOUND_IDEMPOTENCY_CONFLICT",
  );
  expect(await dispatchOne(db)).toBe("blocked");
  expect(
    await db.select().from(outbox).where(eq(outbox.id, changed)),
  ).toMatchObject([{ errorCode: "OUTBOUND_INTENT_CHANGED" }]);
  const privateId = await db.transaction((tx) =>
    stageTestReply(
      tx,
      { ...scope, key: randomUUID() },
      "The fixture amount is INR 125.00.",
    ),
  );
  await db
    .update(privacyFixtures)
    .set({
      snapshot: {
        terms: ["number:125"],
        localTerms: [],
        values: [],
        identifiers: [],
      },
    })
    .where(eq(privacyFixtures.recipientId, recipientId));
  expect(await dispatchOne(db)).toBe("blocked");
  expect(
    await db.select().from(outbox).where(eq(outbox.id, privateId)),
  ).toMatchObject([{ errorCode: "PRIVATE_PAYLOAD_BLOCKED" }]);
  expect(await db.select().from(receipts)).toEqual([]);
});

it("freezes the locally approved Utility template and rejects stale copy or totals", async () => {
  const { workspaceId, invoice, occurrence } = await seed();
  expect(await runWorker("reminders", env)).toMatchObject({ queued: 1 });
  const [job] = await db.select().from(outbox);
  expect(JSON.parse(job.frame!)).toMatchObject({
    type: "template",
    template: {
      name: "cetld_invoice_details_professional_v1",
      language: { code: "en" },
      components: [
        {
          parameters: [
            { text: "Synthetic recipient" },
            { text: "Fixture Tools" },
            { text: invoice.invoiceNumber },
            { text: "INR 125.00" },
            { text: "2020-01-01" },
          ],
        },
      ],
    },
  });
  await db
    .update(workspaceSettings)
    .set({ businessName: "Altered Fixture Tools" })
    .where(eq(workspaceSettings.workspaceId, workspaceId));
  expect(await dispatchOne(db)).toBe("blocked");
  expect(await db.select().from(outbox)).toMatchObject([
    { errorCode: "REMINDER_APPROVAL_CHANGED" },
  ]);
  expect(
    await db.select().from(reminders).where(eq(reminders.id, occurrence.id)),
  ).toMatchObject([{ state: "blocked" }]);
  expect(await db.select().from(receipts)).toEqual([]);
});

it("rolls back a partial fake send and retries a typed failure with the same key", async () => {
  const { workspaceId, recipientId } = await seed();
  const key = randomUUID();
  const id = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key }),
  );
  await expect(
    dispatchOne(db, async (tx, job) => {
      await recordFakeReceipt(tx, job);
      throw new Error("simulated worker interruption");
    }),
  ).rejects.toThrow("simulated worker interruption");
  expect(await db.select().from(receipts)).toEqual([]);
  expect(await db.select().from(outbox)).toMatchObject([
    { state: "queued", attempts: 0, key },
  ]);

  expect(
    await dispatchOne(db, async (tx, job) => {
      await recordFakeReceipt(tx, job);
      throw new TransportError("FAKE_TEMPORARY");
    }),
  ).toBe("retry");
  expect(await db.select().from(receipts)).toEqual([]);
  expect(await db.select().from(outbox)).toMatchObject([
    { state: "queued", attempts: 1, errorCode: "FAKE_TEMPORARY" },
  ]);
  expect(await dispatchOne(db)).toBe("idle");
  await db.update(outbox).set({ availableAt: past }).where(eq(outbox.id, id));
  expect(await dispatchOne(db)).toBe("sent");
  expect(await dispatchOne(db)).toBe("idle");
  expect(await db.select().from(receipts)).toMatchObject([{ outboxId: id }]);

  await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key: randomUUID() }),
  );
  expect(
    await dispatchOne(db, async () => {
      throw new TransportError("FAKE_REJECTED");
    }),
  ).toBe("failed");
  const auth = new Request("http://localhost", {
    headers: { authorization: `Bearer ${env.NEWAPP_WORKER_HEALTH_SECRET}` },
  });
  const health = await getWorkerHealth(auth, "outbound", env);
  expect(health.status).toBe(503);
  expect(await health.json()).toEqual({
    status: "degraded",
    pending: 0,
    review: 1,
  });
});

it("retries a missing privacy snapshot without changing the serialized frame", async () => {
  const { workspaceId, recipientId } = await seed();
  const key = randomUUID();
  const id = await db.transaction((tx) =>
    stageTestReply(tx, { workspaceId, recipientId, key }),
  );
  const [original] = await db.select().from(outbox).where(eq(outbox.id, id));
  await db
    .delete(privacyFixtures)
    .where(eq(privacyFixtures.recipientId, recipientId));
  expect(await dispatchOne(db)).toBe("retry");
  expect(await db.select().from(receipts)).toEqual([]);
  expect(await db.select().from(outbox).where(eq(outbox.id, id))).toMatchObject(
    [
      {
        frame: original.frame,
        key,
        state: "queued",
        errorCode: "SNAPSHOT_UNAVAILABLE",
        attempts: 1,
      },
    ],
  );
  await seedPrivacy(workspaceId, recipientId);
  await db.update(outbox).set({ availableAt: past }).where(eq(outbox.id, id));
  expect(await dispatchOne(db)).toBe("sent");
  expect(await db.select().from(receipts)).toMatchObject([
    { outboxId: id, frameDigest: frameDigest(original.frame!) },
  ]);
});

it("deduplicates inbound events, persists STOP before acknowledgement, and retains unsupported work", async () => {
  const { workspaceId, recipientId } = await seed();
  const createReply = () =>
    db.transaction((tx) =>
      stageTestReply(tx, { workspaceId, recipientId, key: randomUUID() }),
    );
  const accepted = await createReply();
  expect(await dispatchOne(db)).toBe("sent");
  const delivery = {
    workspaceId,
    recipientId,
    key: randomUUID(),
    kind: "delivery_observed",
    outboxId: accepted,
  } as const;
  const observe = () => db.transaction((tx) => enqueueInbound(tx, delivery));
  const ids = await Promise.all([observe(), observe()]);
  expect(ids[0]).toBe(ids[1]);
  await expect(
    db.transaction((tx) =>
      enqueueInbound(tx, {
        workspaceId,
        recipientId,
        key: delivery.key,
        kind: "unsupported",
      }),
    ),
  ).rejects.toThrow("INBOUND_IDEMPOTENCY_CONFLICT");
  await db.transaction((tx) =>
    enqueueInbound(tx, {
      workspaceId,
      recipientId,
      key: randomUUID(),
      kind: "unsupported",
    }),
  );
  const blocked = await createReply();
  await db.transaction((tx) =>
    enqueueInbound(tx, {
      workspaceId,
      recipientId,
      key: randomUUID(),
      kind: "opt_out",
    }),
  );
  expect(await dispatchOne(db)).toBe("blocked");
  expect(
    await db.select().from(outbox).where(eq(outbox.id, blocked)),
  ).toMatchObject([{ errorCode: "CONSENT_REVOKED" }]);
  expect(await runWorker("inbound", env)).toEqual({
    status: "ok",
    done: 2,
    review: 1,
  });
  expect(await runWorker("inbound", env)).toEqual({ status: "ok" });
  expect(await db.select().from(receipts)).toMatchObject([
    { outboxId: accepted, observedAt: expect.any(Date) },
  ]);
  expect(
    await db.select().from(inbox).where(eq(inbox.state, "review")),
  ).toMatchObject([{ errorCode: "UNSUPPORTED_EVENT" }]);
});

it("schedules and accepts an approved occurrence once without touching invoice fields", async () => {
  const { occurrence, invoice } = await seed();
  await Promise.all([runWorker("reminders", env), runWorker("reminders", env)]);
  expect(await db.select().from(outbox)).toMatchObject([
    { key: occurrence.id, state: "queued" },
  ]);
  await runWorker("outbound", env, { fakeSend: true });
  await runWorker("reminders", env);
  await runWorker("outbound", env, { fakeSend: true });
  expect(await db.select().from(receipts)).toHaveLength(1);
  expect(await db.select().from(reminders)).toMatchObject([{ state: "sent" }]);
  expect(await db.select().from(invoices)).toEqual([invoice]);
});

it.each([
  ["cancelled", { followupState: "cancelled" }, "REMINDER_INELIGIBLE"],
  [
    "paid",
    { financialStatus: "paid", amountPaid: "125.00" },
    "REMINDER_INELIGIBLE",
  ],
  [
    "fully settled with stale status",
    { amountPaid: "125.00" },
    "REMINDER_INELIGIBLE",
  ],
  ["another revision", { notes: "Updated fixture" }, "REMINDER_STALE"],
  ["another epoch", { automationVersion: 2n }, "REMINDER_STALE"],
  [
    "external payment authority",
    { externalProvider: "fixture" },
    "REMINDER_INELIGIBLE",
  ],
] as const)(
  "blocks a queued reminder after %s",
  async (_name, update, code) => {
    const { invoice } = await seed();
    expect(await runWorker("reminders", env)).toMatchObject({ queued: 1 });
    await db.update(invoices).set(update).where(eq(invoices.id, invoice.id));
    expect(await runWorker("outbound", env, { fakeSend: true })).toMatchObject({
      blocked: 1,
    });
    expect(await db.select().from(receipts)).toEqual([]);
    expect(await db.select().from(reminders)).toMatchObject([
      { state: "blocked", errorCode: code },
    ]);
  },
);

it("catches payment that commits while dispatch waits on the invoice lock", async () => {
  const { invoice } = await seed();
  await runWorker("reminders", env);
  const updated = Promise.withResolvers<number>();
  const allowCommit = Promise.withResolvers<void>();
  const payment = db.transaction(async (tx) => {
    const [{ pid }] = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    );
    await tx
      .update(invoices)
      .set({ financialStatus: "paid", amountPaid: "125.00" })
      .where(eq(invoices.id, invoice.id));
    updated.resolve(pid);
    await allowCommit.promise;
  });
  const paymentPid = await updated.promise;
  const dispatch = dispatchOne(db);
  try {
    await expect
      .poll(
        async () => {
          // PostgreSQL reports FOR SHARE as RowShareLock on the invoice tuple.
          const [row] = await db.execute<{ waiting: boolean }>(sql`
        select exists (
          select 1 from pg_locks
          where locktype = 'tuple' and relation = 'public.invoices'::regclass
          and mode = 'RowShareLock' and ${paymentPid} = any(pg_blocking_pids(pid))
        ) as waiting`);
          return row.waiting;
        },
        { interval: 20, timeout: 1400 },
      )
      .toBe(true);
  } finally {
    allowCommit.resolve();
    await payment;
    await dispatch;
  }
  expect(await dispatch).toBe("blocked");
  expect(await db.select().from(receipts)).toEqual([]);
});

it("expires only due pending actions and retains their proof", async () => {
  const { invoice, workspaceId, ownerId } = await seed();
  const proposals = invoiceLifecycleProposals;
  const common = {
    workspaceId,
    ownerId,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    revision: "0",
    hadPayment: false,
    hadSentReminder: false,
    snapshot: { fixture: true },
  };
  await db.insert(proposals).values([
    { ...common, idempotencyKey: "due", expiresAt: past },
    { ...common, idempotencyKey: "future", expiresAt: future },
    {
      ...common,
      idempotencyKey: "cancelled",
      expiresAt: past,
      state: "cancelled",
    },
  ]);
  expect(await runWorker("expiry", env)).toEqual({ status: "ok", expired: 1 });
  expect(await runWorker("expiry", env)).toEqual({ status: "ok", expired: 0 });
  expect(await db.select().from(proposals)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        idempotencyKey: "due",
        state: "expired",
        snapshot: { fixture: true },
      }),
      expect.objectContaining({ idempotencyKey: "future", state: "pending" }),
      expect.objectContaining({
        idempotencyKey: "cancelled",
        state: "cancelled",
      }),
    ]),
  );
  expect(await db.select().from(invoices)).toEqual([invoice]);
});

it("archives only old completed pings and retains event identity and protected evidence", async () => {
  const { workspaceId, recipientId, invoice } = await seed();
  const ping = {
    workspaceId,
    recipientId,
    key: randomUUID(),
    kind: "ping",
  } as const;
  const pingId = await db.transaction((tx) => enqueueInbound(tx, ping));
  const freshId = await db.transaction((tx) =>
    enqueueInbound(tx, { ...ping, key: randomUUID() }),
  );
  const proofId = await db.transaction((tx) =>
    enqueueInbound(tx, { ...ping, key: randomUUID(), kind: "opt_out" }),
  );
  await runWorker("inbound", env);
  await db.update(inbox).set({ finishedAt: past }).where(eq(inbox.id, pingId));
  await db.update(inbox).set({ finishedAt: past }).where(eq(inbox.id, proofId));
  expect(await runWorker("retention", env)).toEqual({
    status: "ok",
    archived: 1,
  });
  expect(await runWorker("retention", env)).toEqual({
    status: "ok",
    archived: 0,
  });
  expect(await db.transaction((tx) => enqueueInbound(tx, ping))).toBe(pingId);
  expect(await db.select().from(inbox)).toHaveLength(3);
  expect(await db.select().from(inbox)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: pingId, archivedAt: expect.any(Date) }),
      expect.objectContaining({ id: freshId, archivedAt: null }),
      expect.objectContaining({ id: proofId, archivedAt: null }),
    ]),
  );
  expect(await db.select().from(invoices)).toEqual([invoice]);
});

it("retains a blocked occurrence when payment commits before the scheduler", async () => {
  const { invoice } = await seed();
  await db
    .update(invoices)
    .set({ financialStatus: "paid", amountPaid: "125.00" })
    .where(eq(invoices.id, invoice.id));
  expect(await runWorker("reminders", env)).toEqual({
    status: "ok",
    blocked: 1,
  });
  expect(await runWorker("reminders", env)).toEqual({ status: "ok" });
  expect(await db.select().from(outbox)).toEqual([]);
  expect(await db.select().from(reminders)).toMatchObject([
    { state: "blocked", errorCode: "REMINDER_INELIGIBLE" },
  ]);
});

it("preserves a fixture cancellation made after queueing", async () => {
  const { occurrence } = await seed();
  await runWorker("reminders", env);
  await db
    .update(reminders)
    .set({ state: "cancelled" })
    .where(eq(reminders.id, occurrence.id));
  expect(await runWorker("outbound", env, { fakeSend: true })).toMatchObject({
    blocked: 1,
  });
  expect(await db.select().from(receipts)).toEqual([]);
  expect(await db.select().from(reminders)).toMatchObject([
    { id: occurrence.id, state: "cancelled" },
  ]);
});

it("reads every enabled worker health endpoint without mutating its queue", async () => {
  await seed();
  const request = new Request("http://localhost", {
    headers: { authorization: `Bearer ${env.NEWAPP_WORKER_HEALTH_SECRET}` },
  });
  for (const [name, pending] of Object.entries({
    outbound: 0,
    inbound: 0,
    reminders: 1,
    expiry: 0,
    retention: 0,
  })) {
    const response = await getWorkerHealth(request, name, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", pending, review: 0 });
  }
  expect(await db.select().from(reminders)).toMatchObject([
    { state: "pending" },
  ]);
  expect(await db.select().from(outbox)).toEqual([]);
});
