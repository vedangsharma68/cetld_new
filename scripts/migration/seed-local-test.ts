import postgres from "postgres";
import { getEnv } from "../../src/env";
const env = getEnv();
if (
  env.APP_ENV !== "test" ||
  new URL(env.DATABASE_URL).hostname !== "127.0.0.1"
)
  throw new Error("Only loopback synthetic DB allowed");
const sql = postgres(env.DATABASE_URL, { max: 1, prepare: false });
try {
  await sql`insert into users(id,email,name,role,clerk_user_id,email_verified_at) values('11111111-1111-4111-8111-111111111111','owner@example.test','Synthetic Owner','member','user_fixture_owner',now()),('33333333-3333-4333-8333-333333333333','foreign@example.test','Foreign Owner','member','user_fixture_foreign',now()),('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','banned@example.test','Banned Fixture','viewer','user_fixture_banned',now()) on conflict do nothing`;
  await sql`update users set clerk_banned=true where clerk_user_id='user_fixture_banned'`;
  await sql`insert into workspaces(id,name,owner_id) values('22222222-2222-4222-8222-222222222222','Synthetic Business','11111111-1111-4111-8111-111111111111'),('44444444-4444-4444-8444-444444444444','Foreign Business','33333333-3333-4333-8333-333333333333') on conflict do nothing`;
  await sql`insert into workspace_members(workspace_id,user_id,role) values('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','owner'),('44444444-4444-4444-8444-444444444444','33333333-3333-4333-8333-333333333333','owner') on conflict do nothing`;
  await sql`insert into workspaces(id,name,owner_id) values('77777777-7777-4777-8777-777777777777','Synthetic Secondary Business','11111111-1111-4111-8111-111111111111') on conflict do nothing`;
  await sql`insert into workspace_members(workspace_id,user_id,role) values('77777777-7777-4777-8777-777777777777','11111111-1111-4111-8111-111111111111','owner') on conflict do nothing`;
  // Profile editing and reminder workflow tests can run in parallel.
  const settingsWorkspace = "f2000000-0000-4000-8000-000000000001";
  const settingsOwner = "11111111-1111-4111-8111-111111111111";
  await sql`insert into workspaces(id,name,owner_id)
    values(${settingsWorkspace},'Synthetic Settings Test Business',${settingsOwner}) on conflict do nothing`;
  await sql`insert into workspace_members(workspace_id,user_id,role)
    values(${settingsWorkspace},${settingsOwner},'owner') on conflict do nothing`;
  await sql`insert into users(id,email,name,role,clerk_user_id,email_verified_at)
    values ('e0000000-0000-4000-8000-000000000001','history-member@example.test','History Member','viewer','user_fixture_history_member',now()) on conflict do nothing`;
  await sql`insert into workspace_members(workspace_id,user_id,role)
    values ('77777777-7777-4777-8777-777777777777','e0000000-0000-4000-8000-000000000001','member') on conflict do nothing`;
  await sql`insert into customers(id,workspace_id,name) values('55555555-5555-4555-8555-555555555555','44444444-4444-4444-8444-444444444444','Foreign private customer') on conflict do nothing`;
  await sql`insert into hosted_whatsapp.accounts (id,workspace_id,waba_id,phone_number_id,intake_since)
    values ('b1011111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','901','902',now()),
    ('b1022222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444','903','904',now())`;
  await sql`insert into hosted_whatsapp.recipients (id,account_id,workspace_id,phone,owner_id,verified_at,verification_reference)
    values ('b2011111-1111-4111-8111-111111111111','b1011111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','+12025550110','11111111-1111-4111-8111-111111111111',now(),'Synthetic owner'),
    ('b2022222-2222-4222-8222-222222222222','b1022222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444','+12025550111','33333333-3333-4333-8333-333333333333',now(),'Synthetic foreign owner')`;
  await sql`insert into hosted_whatsapp.events (id,account_id,workspace_id,recipient_id,provider_id,kind,phone,digest,payload,state)
    values ('b3011111-1111-4111-8111-111111111111','b1011111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','b2011111-1111-4111-8111-111111111111','wamid.synthetic-browser-owner','message','+12025550110',repeat('a',64),'{"message_type":"text","message_text":"Synthetic invoice review request"}','applied'),
    ('b3022222-2222-4222-8222-222222222222','b1022222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444','b2022222-2222-4222-8222-222222222222','wamid.synthetic-browser-foreign','message','+12025550111',repeat('a',64),'{"message_type":"text","message_text":"Synthetic foreign conversation"}','applied')`;
  await sql`insert into hosted_whatsapp.deliveries (account_id,workspace_id,recipient_id,source_event_id,kind,state,frame,frame_digest,admission_revision,attempt_token)
    values ('b1011111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','b2011111-1111-4111-8111-111111111111','b3011111-1111-4111-8111-111111111111','reply','ambiguous',
      '{"type":"text","text":{"body":"Synthetic reply awaiting delivery evidence"},"provider_only":"private fixture value"}',
      repeat('b',64),repeat('c',64),'b4011111-1111-4111-8111-111111111111')`;
  await sql`insert into invoices(id,workspace_id,owner_id,invoice_number,amount,currency) values('cccccccc-cccc-4ccc-8ccc-cccccccccccc','22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','SYNTHETIC-HISTORY','12.34','INR')`;
  // The invoice-overview test compares whole-workspace totals while other
  // browser workers create drafts. Give it an owner and ledger of its own.
  const invoiceTestOwner = "f1000000-0000-4000-8000-000000000001";
  await sql`insert into users(id,email,name,role,clerk_user_id,email_verified_at)
    values (${invoiceTestOwner},'invoice-overview@example.test','Invoice Overview Owner','viewer','user_fixture_invoice_overview',now())`;
  const invoiceTestWorkspaces = [
    {
      id: "f1000000-0000-4000-8000-000000000002",
      name: "Invoice Test Primary",
      amount: "12.34",
    },
    {
      id: "f1000000-0000-4000-8000-000000000003",
      name: "Invoice Test Selected",
      amount: "9007199254740993.00",
    },
  ];
  for (const { id, name, amount } of invoiceTestWorkspaces) {
    await sql`insert into workspaces(id,name,owner_id)
      values (${id},${name},${invoiceTestOwner})`;
    await sql`insert into workspace_members(workspace_id,user_id,role)
      values (${id},${invoiceTestOwner},'owner')`;
    await sql`insert into invoices(workspace_id,owner_id,invoice_number,amount,currency)
      values (${id},${invoiceTestOwner},'INVOICE-TEST-BASELINE',${amount},'INR')`;
  }
  // A queued reminder and an uncertain receipt exercise the web pause without a provider.
  await sql`insert into customers(id,workspace_id,name,phone)
    values ('b5100000-0000-4000-8000-000000000001','77777777-7777-4777-8777-777777777777','Synthetic Reminder Customer','+12025550112')`;
  await sql`insert into invoices(id,workspace_id,owner_id,customer_id,invoice_number,amount,currency,financial_status,followup_state,next_follow_up_at)
    values ('b5100000-0000-4000-8000-000000000002','77777777-7777-4777-8777-777777777777','11111111-1111-4111-8111-111111111111','b5100000-0000-4000-8000-000000000001','SYNTHETIC-REMINDER','8.35','INR','open','scheduled',now() + interval '2 hours')`;
  await sql`insert into hosted_whatsapp.accounts (id,workspace_id,waba_id,phone_number_id,intake_since)
    values ('b5100000-0000-4000-8000-000000000003','77777777-7777-4777-8777-777777777777','905','906',now())`;
  await sql`insert into hosted_whatsapp.recipients (id,account_id,workspace_id,phone,customer_id,verified_at,verification_reference)
    values ('b5100000-0000-4000-8000-000000000004','b5100000-0000-4000-8000-000000000003','77777777-7777-4777-8777-777777777777','+12025550112','b5100000-0000-4000-8000-000000000001',now(),'Synthetic reminder fixture')`;
  await sql`insert into hosted_whatsapp.events (id,account_id,workspace_id,recipient_id,provider_id,kind,phone,digest,payload,state)
    values ('b5100000-0000-4000-8000-000000000005','b5100000-0000-4000-8000-000000000003','77777777-7777-4777-8777-777777777777','b5100000-0000-4000-8000-000000000004','wamid.synthetic-reminder-opt-in','message','+12025550112',repeat('d',64),'{"message_type":"text","message_text":"Synthetic reminder consent"}','applied')`;
  await sql`insert into hosted_whatsapp.consent_grants (event_id,account_id,workspace_id,recipient_id,category)
    values ('b5100000-0000-4000-8000-000000000005','b5100000-0000-4000-8000-000000000003','77777777-7777-4777-8777-777777777777','b5100000-0000-4000-8000-000000000004','reminder')`;
  const schedule = [
    {
      id: "b5100000-0000-4000-8000-000000000006",
      hours: 1,
      body: "Synthetic reminder with an uncertain receipt",
      state: "ambiguous",
    },
    {
      id: "b5100000-0000-4000-8000-000000000007",
      hours: 2,
      body: "Synthetic queued reminder",
      state: "queued",
    },
    {
      id: "b5100000-0000-4000-8000-000000000008",
      hours: 3,
      body: "Synthetic approved reminder",
      state: "approved",
    },
  ];
  for (const { id, hours, body, state } of schedule) {
    await sql`insert into hosted_whatsapp.reminder_approvals
      (id,workspace_id,account_id,recipient_id,invoice_id,owner_id,scheduled_for,approved_at,approval_reference,
      phone,invoice_revision,automation_version,catalog_revision,body,parameters,state)
      values (${id},'77777777-7777-4777-8777-777777777777','b5100000-0000-4000-8000-000000000003',
      'b5100000-0000-4000-8000-000000000004','b5100000-0000-4000-8000-000000000002',
      '11111111-1111-4111-8111-111111111111',now() + ${hours} * interval '1 hour',now(),'Synthetic reviewed draft',
      '+12025550112',0,'0','synthetic',${body},'[]',${state === "approved" ? "approved" : "queued"})`;
    if (state === "approved") continue;
    await sql`insert into hosted_whatsapp.deliveries
      (workspace_id,account_id,recipient_id,invoice_id,reminder_approval_id,consent_event_id,kind,state,frame,frame_digest,admission_revision,attempt_token)
      values ('77777777-7777-4777-8777-777777777777','b5100000-0000-4000-8000-000000000003','b5100000-0000-4000-8000-000000000004',
      'b5100000-0000-4000-8000-000000000002',${id},'b5100000-0000-4000-8000-000000000005','reminder',${state},'{}',
      repeat('e',64),repeat('f',64),${state === "ambiguous" ? "b5100000-0000-4000-8000-000000000009" : null})`;
  }
  for (let i = 0; i < 26; i++)
    await sql`insert into invoice_correction_audits(id,workspace_id,owner_id,invoice_id,source_kind,source_event_id,values,before_snapshot,after_snapshot) values(${`dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, "0")}`},'22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','cccccccc-cccc-4ccc-8ccc-cccccccccccc','dashboard',${"synthetic-source-" + i},'{"notes":"Changed safely"}','{"notes":"Original private value","opaque":"0011"}','{"notes":"Changed safely","opaque":"0011"}')`;
  for (let i = 0; i < 26; i++)
    await sql`insert into business_records(id,workspace_id,record_type,name) values(${`aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`},'22222222-2222-4222-8222-222222222222','sample',${"Paging example " + i})`;
  await sql`insert into business_records(id,workspace_id,record_type,name,custom_fields) values('88888888-8888-4888-8888-888888888888','22222222-2222-4222-8222-222222222222','supplier','Synthetic supplier','{"reference_label":"0011"}') on conflict do nothing`;
  await sql`insert into business_records(id,workspace_id,record_type,name,deleted_at,deleted_by) values('88888888-8888-4888-8888-888888888889','22222222-2222-4222-8222-222222222222','supplier','Deleted synthetic supplier',now(),'11111111-1111-4111-8111-111111111111') on conflict do nothing`;
  await sql`insert into signup_invites_v2(email,code_hash,expires_at) values('invited@example.test',encode(sha256(convert_to(${"a".repeat(64)},'UTF8')),'hex'),now()+interval '1 hour'),('expired@example.test',encode(sha256(convert_to(${"b".repeat(64)},'UTF8')),'hex'),now()-interval '1 hour')`;
  await sql`insert into signup_invites_v2(email,code_hash,expires_at) values('concurrent@example.test',encode(sha256(convert_to(${"c".repeat(64)},'UTF8')),'hex'),now()+interval '1 hour')`;
} finally {
  await sql.end();
}
