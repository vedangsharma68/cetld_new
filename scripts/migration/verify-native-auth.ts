import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { getEnv } from "../../src/env";
import { syncClerkIdentity } from "../../src/server/modules/auth/clerk-identity";
import { acceptWorkspaceInvite } from "../../src/server/modules/auth/invite";

const env = getEnv();
if (
  env.APP_ENV !== "test" ||
  new URL(env.DATABASE_URL).hostname !== "127.0.0.1"
)
  throw Error("Synthetic loopback only");
const sql = postgres(env.DATABASE_URL, { max: 1, prepare: false });
const identity = {
  id: "user_native_clerk",
  name: "Synthetic New Owner",
  email: "invited@example.test",
  banned: false,
  updatedAt: Date.now(),
  externalId: null,
  businessName: "Own Business",
};
const targetWorkspace = "44444444-4444-4444-8444-444444444444";

try {
  await syncClerkIdentity(
    { ...identity, email: null, updatedAt: identity.updatedAt - 1 },
    "msg_unverified",
  );
  assert.equal(
    (await sql`select id from users where clerk_user_id=${identity.id}`).length,
    0,
  );
  await Promise.all([
    syncClerkIdentity(identity, "msg_native_created"),
    syncClerkIdentity(identity, "msg_native_created"),
  ]);
  await syncClerkIdentity(identity);
  const [created] =
    await sql`select id, role from users where clerk_user_id=${identity.id}`;
  assert.equal(created!.role, "viewer");
  const owned = await sql`
    select w.id, w.slug, w.name, s.business_name, m.role
    from workspaces w
    join workspace_settings s on s.workspace_id=w.id
    join workspace_members m on m.workspace_id=w.id and m.user_id=w.owner_id
    where w.owner_id=${created!.id}`;
  assert.equal(owned.length, 1);
  assert.match(owned[0]!.slug, /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/);
  assert.equal(owned[0]!.business_name, identity.businessName);
  assert.equal(owned[0]!.name, identity.businessName);
  assert.equal(owned[0]!.role, "owner");
  assert.equal(
    (
      await sql`select count(*)::int n from clerk_webhook_receipts where id='msg_native_created'`
    )[0]!.n,
    1,
  );
  await sql`update users set role='admin' where id=${created!.id}`;
  await syncClerkIdentity(
    {
      ...identity,
      name: "Changed",
      banned: true,
      updatedAt: identity.updatedAt + 2,
    },
    "msg_native_ban",
  );
  await syncClerkIdentity(
    { ...identity, updatedAt: identity.updatedAt + 1 },
    "msg_native_stale",
  );
  const [banned] =
    await sql`select role, clerk_banned from users where id=${created!.id}`;
  assert.deepEqual({ ...banned }, { role: "admin", clerk_banned: true });
  await syncClerkIdentity(
    { ...identity, updatedAt: identity.updatedAt + 3 },
    "msg_native_unban",
  );

  const invite = "a".repeat(64);
  const digest = createHash("sha256").update(invite).digest("hex");
  await sql`update signup_invites_v2 set workspace_id=${targetWorkspace} where code_hash=${digest}`;
  await assert.rejects(
    acceptWorkspaceInvite(
      "11111111-1111-4111-8111-111111111111",
      invite,
      "owner@example.test",
    ),
    { statusCode: 404 },
  );
  await assert.rejects(
    acceptWorkspaceInvite(created!.id, "b".repeat(64), identity.email!),
    {
      statusCode: 404,
    },
  );
  const claims = await Promise.all([
    acceptWorkspaceInvite(created!.id, invite, identity.email!),
    acceptWorkspaceInvite(created!.id, invite, identity.email!),
  ]);
  assert.deepEqual(claims, [
    { workspaceId: targetWorkspace },
    { workspaceId: targetWorkspace },
  ]);
  const [member] =
    await sql`select role from workspace_members where workspace_id=${targetWorkspace} and user_id=${created!.id}`;
  assert.equal(member!.role, "member");

  await syncClerkIdentity(
    { id: identity.id, deleted: true },
    "msg_native_delete",
  );
  await syncClerkIdentity(
    { ...identity, updatedAt: identity.updatedAt + 4 },
    "msg_native_late",
  );
  assert.ok(
    (await sql`select deleted_at from users where id=${created!.id}`)[0]!
      .deleted_at,
  );
  const earlyDelete = {
    ...identity,
    id: "user_native_early_delete",
    email: "deleted-before-create@example.test",
  };
  await syncClerkIdentity(
    { id: earlyDelete.id, deleted: true },
    "msg_early_delete",
  );
  await syncClerkIdentity(earlyDelete, "msg_late_create");
  assert.equal(
    (await sql`select id from users where clerk_user_id=${earlyDelete.id}`)
      .length,
    0,
  );
  assert.equal(
    (
      await sql`select column_name from information_schema.columns
    where table_name in ('users','email_signup_verifications') and column_name='password_hash'`
    ).length,
    0,
  );
  // Preserve imported customer extension/integration state without exposing internal metadata.
  const { customerRepository } =
    await import("../../src/server/modules/customers/customers.repository");
  const customer = await customerRepository.create(
    "11111111-1111-4111-8111-111111111111",
    {
      workspaceId: "22222222-2222-4222-8222-222222222222",
      name: "Extension",
      customFields: { school: "Example", year: 2026 },
    },
  );
  assert.ok(customer);
  await sql`update customers set metadata='{"private":"retained"}',external_provider='zoho',external_customer_id='synthetic-id',reminder_tone='firm' where id=${customer.id}`;
  await customerRepository.update(
    "11111111-1111-4111-8111-111111111111",
    customer.id,
    { name: "Renamed" },
  );
  const customerRead = await customerRepository.find(
    "11111111-1111-4111-8111-111111111111",
    customer.id,
  );
  assert.equal(customerRead?.customFields.school, "Example");
  assert.equal(Object.hasOwn(customerRead!, "metadata"), false);
  assert.equal(Object.hasOwn(customerRead!, "externalCustomerId"), false);
  const preserved = (
    await sql`select metadata,external_customer_id,reminder_tone from customers where id=${customer.id}`
  )[0]!;
  assert.equal(preserved.metadata.private, "retained");
  assert.equal(preserved.external_customer_id, "synthetic-id");
  assert.equal(preserved.reminder_tone, "firm");
  await customerRepository.remove(
    "11111111-1111-4111-8111-111111111111",
    customer.id,
  );
  // Native invoice repository isolation, customer FK, upload reservation and durable deletion.
  const { invoiceRepository } =
    await import("../../src/server/modules/invoices/invoices.repository");
  const owner = "11111111-1111-4111-8111-111111111111",
    workspace = "22222222-2222-4222-8222-222222222222",
    foreign = "33333333-3333-4333-8333-333333333333";
  const invoice = await invoiceRepository.create(owner, {
    workspaceId: workspace,
    invoiceNumber: "NATIVE-PDF-1",
    amount: "12.34",
    currency: "INR",
  });
  assert.ok(invoice);
  assert.equal(invoice.ownerId, owner);
  assert.equal(await invoiceRepository.find(foreign, invoice.id), null);
  assert.equal(
    await invoiceRepository.create(owner, {
      workspaceId: workspace,
      customerId: "55555555-5555-4555-8555-555555555555",
      invoiceNumber: "FOREIGN-CUSTOMER",
      amount: "1.00",
      currency: "INR",
    }),
    null,
  );
  const path = `${invoice.ownerId}/${invoice.id}.pdf`;
  assert.ok(
    await invoiceRepository.reserveUpload(
      owner,
      invoice.id,
      { fileName: "a.pdf", mimeType: "application/pdf", size: 25 },
      path,
    ),
  );
  assert.equal(
    await invoiceRepository.reserveUpload(
      owner,
      invoice.id,
      { fileName: "b.pdf", mimeType: "application/pdf", size: 26 },
      path,
    ),
    null,
  ); // Synthetic orphan cleanup tombstone, independent of reversible invoice deletion.
  assert.equal(
    typeof (invoiceRepository as unknown as Record<string, unknown>).remove,
    "undefined",
  );
  await sql`insert into storage_cleanup_jobs(path,request_id,not_before) values(${path},'retained-invoice-must-not-clean',clock_timestamp()-interval '1 second')`;
  assert.equal(
    (await invoiceRepository.dueCleanup()).some((j) => j.path === path),
    false,
  );
  const retainedPath = path;
  const orphanPath = owner + "/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.pdf";
  await sql`insert into storage_cleanup_jobs(path,request_id) values(${orphanPath},'synthetic-orphan-cleanup')`;
  assert.ok(await invoiceRepository.find(owner, invoice.id));
  assert.equal(
    (await invoiceRepository.dueCleanup()).some((j) => j.path === path),
    false,
  );
  await sql`update storage_cleanup_jobs set not_before=clock_timestamp()-interval '1 second' where path=${orphanPath}`;
  const due = (await invoiceRepository.dueCleanup()).find(
    (j) => j.path === orphanPath,
  );
  assert.ok(due);
  await invoiceRepository.finishCleanup(due.id);
  assert.equal(
    (
      await sql`select count(*)::int as n from storage_cleanup_jobs where id=${due.id}`
    )[0]!.n,
    1,
  );
  assert.equal(
    (await invoiceRepository.dueCleanup()).some((j) => j.id === due.id),
    false,
  );
  // Exact atomic payment persistence and idempotency on native PostgreSQL.
  const { paymentService } =
    await import("../../src/server/modules/invoices/payments.service");
  const paidInvoice = await invoiceRepository.create(owner, {
    workspaceId: workspace,
    invoiceNumber: "NATIVE-PAYMENT",
    amount: "12.34",
    currency: "INR",
  });
  assert.ok(paidInvoice);
  const paymentInput = {
    amount: "2.33",
    settleRemaining: false,
    reference: null,
    idempotencyKey: "native-bound-payment",
  };
  const paymentResults = await Promise.all([
    paymentService.record(owner, paidInvoice.id, paymentInput),
    paymentService.record(owner, paidInvoice.id, paymentInput),
  ]);
  assert.equal(paymentResults[0]?.id, paymentResults[1]?.id);
  assert.equal(
    (
      await sql`select count(*)::int as n from payments where invoice_id=${paidInvoice.id}`
    )[0]!.n,
    1,
  );
  assert.equal(
    (await invoiceRepository.find(owner, paidInvoice.id))?.amountPaid,
    "2.33",
  );
  await assert.rejects(
    () =>
      paymentService.record(foreign, paidInvoice.id, {
        ...paymentInput,
        idempotencyKey: "foreign-payment",
      }),
    { code: "INVOICE_NOT_FOUND" },
  );
  await assert.rejects(
    () =>
      paymentService.record(owner, paidInvoice.id, {
        ...paymentInput,
        amount: "3.00",
      }),
    { code: "IDEMPOTENCY_MISMATCH" },
  );
  await assert.rejects(
    () =>
      paymentService.record(owner, paidInvoice.id, {
        ...paymentInput,
        amount: "100.00",
        idempotencyKey: "too-much",
      }),
    { code: "INVALID_PAYMENT" },
  );
  await paymentService.record(owner, paidInvoice.id, {
    settleRemaining: true,
    reference: "settle",
    idempotencyKey: "native-settle",
  });
  assert.equal(
    (await invoiceRepository.find(owner, paidInvoice.id))?.amountPaid,
    "12.34",
  );
  assert.equal(
    (await invoiceRepository.find(owner, paidInvoice.id))?.financialStatus,
    "paid",
  );
  const paidState = (
    await sql`select metadata,followup_state,next_follow_up_at from invoices where id=${paidInvoice.id}`
  )[0]!;
  assert.equal(paidState.followup_state, "cancelled");
  assert.equal(paidState.next_follow_up_at, null);
  assert.equal(paidState.metadata.followup_state, "cancelled");
  assert.equal(paidState.metadata.next_follow_up_at, null);
  await assert.rejects(
    () => sql`delete from invoices where id=${paidInvoice.id}`,
  );
  assert.equal(
    (
      await sql`select count(*)::int as n from invoices where id=${paidInvoice.id}`
    )[0]!.n,
    1,
  );
  assert.equal(
    (
      await sql`select count(*)::int as n from storage_cleanup_jobs where request_id='ledger-delete'`
    )[0]!.n,
    0,
  );
  assert.ok(retainedPath);

  console.log(
    "Native Clerk reconciliation, session ban state, workspace invites, customer isolation and invoice ledger proofs passed",
  );
} finally {
  await sql.end();
}
