import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { users } from "../../src/server/db/schema";
import type { WorkerEnv } from "../../src/server/modules/workers/config";
import { openWorkerDatabase } from "../../src/server/modules/workers/db";
import {
  fixtureCustomerMatches,
  fixtureAuthority,
  fixtureClock,
  verifiedFixtureOwner,
} from "../../src/server/modules/workers/recipient-scope";
import {
  consentEvidence,
  privacyFixtures,
  recipients,
} from "../../src/server/modules/workers/schema";

// These telephone numbers are reserved for fictional use. The binding adapter
// still requires the existing loopback-only worker database.
const fixturePhone = z.string().regex(/^\+120255501[0-9]{2}$/);
const scope = z.strictObject({ workspaceId: z.uuid(), ownerId: z.uuid() });
const setup = scope
  .extend({
    ownerPhone: fixturePhone,
    customerId: z.uuid(),
    customerPhone: fixturePhone,
  })
  .refine((input) => input.ownerPhone !== input.customerPhone);

export async function registerFreshFixtureRecipients(
  env: WorkerEnv,
  input: unknown,
) {
  const { workspaceId, ownerId, ownerPhone, customerId, customerPhone } =
    setup.parse(input);
  const connection = openWorkerDatabase(env);
  try {
    return await connection.db.transaction(async (tx) => {
      const verifiedAt = new Date();
      const [account] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, ownerId), isNotNull(users.emailVerifiedAt)))
        .for("share");
      if (
        !account ||
        !(await verifiedFixtureOwner(tx, { workspaceId, ownerId, verifiedAt }))
      )
        throw new Error("FRESH_FIXTURE_OWNER_UNVERIFIED");
      const customer = { workspaceId, customerId, fixturePhone: customerPhone };
      if (!(await fixtureCustomerMatches(tx, customer)))
        throw new Error("FRESH_FIXTURE_CUSTOMER_UNVERIFIED");

      const ownerRecipientId = randomUUID();
      const customerRecipientId = randomUUID();
      await tx.insert(recipients).values([
        {
          id: ownerRecipientId,
          workspaceId,
          ownerId,
          fixturePhone: ownerPhone,
          verificationId: randomUUID(),
          verifiedAt,
          consentedAt: verifiedAt,
          categories: ["customer_service"],
        },
        { ...customer, id: customerRecipientId, categories: [] },
      ]);
      // The smoke uses synthetic records and intentionally supplies no real
      // identifiers or protected values to the privacy adapter.
      await tx.insert(privacyFixtures).values(
        [ownerRecipientId, customerRecipientId].map((recipientId) => ({
          workspaceId,
          recipientId,
          snapshot: { terms: [], localTerms: [], values: [], identifiers: [] },
        })),
      );
      return { ownerRecipientId, customerRecipientId };
    });
  } finally {
    await connection.close();
  }
}

export async function recordFreshFixtureServiceConsent(
  env: WorkerEnv,
  input: {
    workspaceId: string;
    customerRecipientId: string;
    customerPhone: string;
  },
) {
  const customer = z
    .strictObject({
      workspaceId: z.uuid(),
      customerRecipientId: z.uuid(),
      customerPhone: fixturePhone,
    })
    .parse(input);
  const connection = openWorkerDatabase(env);
  try {
    await connection.db.transaction(async (tx) => {
      const [granted] = await tx
        .update(recipients)
        .set({ categories: ["customer_service"], consentedAt: fixtureClock })
        .where(
          and(
            eq(recipients.workspaceId, customer.workspaceId),
            eq(recipients.id, customer.customerRecipientId),
            eq(recipients.fixturePhone, customer.customerPhone),
            isNotNull(recipients.customerId),
            isNull(recipients.consentedAt),
            isNull(recipients.revokedAt),
          ),
        )
        .returning();
      if (!granted?.consentedAt)
        throw new Error("FRESH_FIXTURE_CONSENT_CONTEXT_INVALID");
      const authority = await fixtureAuthority(
        tx,
        {
          workspaceId: granted.workspaceId,
          recipientId: granted.id,
        },
        "customer_service",
      );
      if (authority.error)
        throw new Error("FRESH_FIXTURE_CONSENT_CONTEXT_INVALID");
      await tx.insert(consentEvidence).values({
        id: randomUUID(),
        workspaceId: granted.workspaceId,
        recipientId: granted.id,
        source: "verbal",
        textVersion: "fresh-install-fixture-service-v1",
        categories: granted.categories,
        consentedAt: granted.consentedAt,
      });
    });
  } finally {
    await connection.close();
  }
}
