import type { PendingQuery, Row } from "postgres";
import {
  queryProof,
  relationError,
  type AuditTxn,
  type Proof,
  type TableName,
} from "./snapshot-audit-core";

type Side = "legacy" | "candidate";
type Projection = {
  legacy: string;
  candidate: string;
  query: (tx: AuditTxn, side: Side) => PendingQuery<Row[]>;
};

// These projections follow the reviewed candidate planner's fields. Values
// outside this set are still included in the raw legacy table checksum.
const sameColumns: Record<string, readonly string[]> = {
  workspaces: ["id", "owner_id", "name", "slug", "created_at", "updated_at"],
  workspace_members: [
    "workspace_id",
    "user_id",
    "role",
    "created_at",
    "updated_at",
  ],
  customers: [
    "id",
    "workspace_id",
    "name",
    "company_name",
    "email",
    "phone",
    "metadata",
    "custom_fields",
    "created_at",
    "updated_at",
    "external_provider",
    "external_customer_id",
    "last_synced_at",
    "sync_status",
    "last_sync_error",
    "reminder_tone",
  ],
  profiles: ["user_id", "full_name", "avatar_url", "created_at", "updated_at"],
  business_records: [
    "id",
    "workspace_id",
    "record_type",
    "name",
    "custom_fields",
    "created_at",
    "updated_at",
    "deleted_at",
    "deleted_by",
  ],
  workspace_settings: [
    "workspace_id",
    "business_name",
    "default_currency",
    "default_timezone",
    "follow_up_preferences",
    "created_at",
    "updated_at",
    "whatsapp_owner_attested_at",
    "whatsapp_owner_attested_by",
    "whatsapp_owner_phone",
    "owner_bot_preferences",
    "offline_invoice_provenance",
  ],
  workspace_ai_settings: [
    "workspace_id",
    "primary_model",
    "fallback_model",
    "created_at",
    "updated_at",
    "offline_invoice_provenance",
  ],
  invoice_correction_audits: [
    "id",
    "workspace_id",
    "owner_id",
    "invoice_id",
    "source_kind",
    "source_event_id",
    "values",
    "before_snapshot",
    "after_snapshot",
    "created_at",
  ],
  invoice_number_sequences: ["workspace_id", "invoice_year", "last_value"],
};
const invoices = [
  "id",
  "workspace_id",
  "customer_id",
  "invoice_number",
  "issue_date",
  "due_date",
  "currency",
  "notes",
  "metadata",
  "created_at",
  "updated_at",
  "external_provider",
  "external_invoice_id",
  "last_synced_at",
  "sync_status",
  "last_sync_error",
  "followup_state",
  "next_follow_up_at",
  "last_follow_up_at",
  "reminder_count",
  "customer_phone",
  "follow_up_settings",
  "automation_version",
  "deleted_at",
  "deleted_by",
  "custom_fields",
];
const payments = [
  "id",
  "workspace_id",
  "invoice_id",
  "paid_at",
  "method",
  "reference",
  "metadata",
  "created_at",
  "updated_at",
  "external_provider",
  "external_payment_id",
  "last_synced_at",
  "sync_status",
  "last_sync_error",
  "idempotency_key",
  "settle_remaining",
];
const reversals = [
  "id",
  "workspace_id",
  "invoice_id",
  "payment_id",
  "proposal_id",
  "actor_id",
  "reason",
  "recorded_at",
];
const reopenings = [
  "id",
  "workspace_id",
  "owner_id",
  "phone",
  "invoice_id",
  "source_message_id",
  "invoice_number",
  "currency",
  "expected_updated_at",
  "ledger_fingerprint",
  "payment_ids",
  "state",
  "created_at",
  "expires_at",
  "decision_message_id",
  "result",
];

const auditProjections: Record<string, Projection> = {
  ...Object.fromEntries(
    Object.entries(sameColumns).map(([table, columns]) => [
      table,
      {
        legacy: `public.${table}`,
        candidate: `public.${table}`,
        query: (tx: AuditTxn) =>
          tx`select ${tx(columns)} from public.${tx(table)}`,
      },
    ]),
  ),
  users: {
    legacy: "auth.users",
    candidate: "public.users",
    query: (tx, side) =>
      side === "legacy"
        ? tx`
      select id, lower(btrim(email)) as email,
        case when jsonb_typeof(raw_user_meta_data->'name')='string' then raw_user_meta_data->>'name' end as name,
        nullif(encrypted_password,'') as password_hash, email_confirmed_at as email_verified_at, banned_until, deleted_at,
        'member'::text as role, 0 as session_version,
        (not coalesce(is_anonymous,false) and not coalesce(is_sso_user,false)
          and coalesce(phone,'')='' and coalesce(email_change,'')='' and coalesce(phone_change,'')=''
          and (coalesce(encrypted_password,'')='' or encrypted_password ~ '^[$]2[aby][$][0-9]{2}[$][./A-Za-z0-9]{53}$')) as supported
      from auth.users`
        : tx`select id, email, name, password_hash, email_verified_at, banned_until, deleted_at,
        role, session_version, true as supported from public.users`,
  },
  provider_accounts: {
    legacy: "auth.identities",
    candidate: "public.provider_accounts",
    query: (tx, side) =>
      side === "legacy"
        ? tx`
      select a.provider, a.provider_id as provider_account_id, a.user_id,
        coalesce(a.provider='google' and a.provider_id<>'' and a.identity_data->>'sub'=a.provider_id
          and lower(a.identity_data->>'email')=lower(btrim(u.email)) and a.identity_data->'email_verified'='true'::jsonb
          and u.email_confirmed_at is not null,false) as supported
      from auth.identities a left join auth.users u on u.id=a.user_id where a.provider is distinct from 'email'`
        : tx`select provider, provider_account_id, user_id, true as supported from public.provider_accounts`,
  },
  invoices: {
    legacy: "public.invoices",
    candidate: "public.invoices",
    query: (tx, side) =>
      side === "legacy"
        ? tx`
      select row_data.*, w.owner_id from (select ${tx(invoices)}, trim_scale(total_amount) as amount,
        trim_scale(amount_paid) as amount_paid, status::text as financial_status from public.invoices) row_data
      left join public.workspaces w on w.id=row_data.workspace_id`
        : tx`select ${tx(invoices)}, trim_scale(amount) as amount, trim_scale(amount_paid) as amount_paid,
        financial_status, owner_id from public.invoices`,
  },
  payments: {
    legacy: "public.payments",
    candidate: "public.payments",
    query: (tx) =>
      tx`select ${tx(payments)}, trim_scale(amount) as amount from public.payments`,
  },
  payment_reversals: {
    legacy: "public.payment_reversals",
    candidate: "public.payment_reversals",
    query: (tx) =>
      tx`select ${tx(reversals)}, trim_scale(amount) as amount from public.payment_reversals`,
  },
  invoice_reopening_proposals: {
    legacy: "public.invoice_reopening_proposals",
    candidate: "public.invoice_reopening_proposals",
    query: (tx) =>
      tx`select ${tx(reopenings)}, trim_scale(amount) as amount from public.invoice_reopening_proposals`,
  },
};

export const comparableLegacyTables = new Set(
  Object.values(auditProjections).map(({ legacy }) => legacy),
);
export const projectionNames = Object.keys(auditProjections).sort();

export async function readComparableProofs(
  tx: AuditTxn,
  side: Side,
  tables: TableName[],
) {
  const present = new Set(
    tables.map(({ schema, table }) => `${schema}.${table}`),
  );
  const result: Record<string, Proof | null> = {};
  for (const name of projectionNames) {
    const projection = auditProjections[name];
    const requires =
      side === "legacy" && name === "provider_accounts"
        ? "auth.users"
        : side === "legacy" && name === "invoices"
          ? "public.workspaces"
          : null;
    if (
      !present.has(projection[side]) ||
      (requires && !present.has(requires))
    ) {
      result[name] = null;
      continue;
    }
    try {
      result[name] = await queryProof(tx, projection.query(tx, side));
    } catch (error) {
      throw relationError(`Cannot hash projection ${projection[side]}`, error);
    }
  }
  return result;
}
