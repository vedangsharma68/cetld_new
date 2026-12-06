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
