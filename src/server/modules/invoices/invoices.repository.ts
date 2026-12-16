import "server-only";
import { ConflictError } from "@/server/lib/errors";
import { planInvoiceNumber } from "./invoice-number-plan";
import { and, eq, exists, count, desc, sql, isNull, ilike } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  invoices,
  workspaceMembers,
  workspaceSettings,
  workspaces,
  customers,
  storageCleanup,
} from "@/server/db/schema";
import type {
  CreateInvoiceInput,
  InvoiceFilters,
  InvoiceUploadInput,
  ListedInvoice,
} from "@/shared/schemas/invoices.schema";
const publicColumns = {
  id: invoices.id,
  workspaceId: invoices.workspaceId,
  ownerId: invoices.ownerId,
  customerId: invoices.customerId,
  invoiceNumber: invoices.invoiceNumber,
  amount: invoices.amount,
  amountPaid: invoices.amountPaid,
  financialStatus: invoices.financialStatus,
  deletedAt: invoices.deletedAt,
  currency: invoices.currency,
  status: invoices.status,
  filePath: invoices.filePath,
  originalFileName: invoices.originalFileName,
  fileSize: invoices.fileSize,
  mimeType: invoices.mimeType,
  uploadedAt: invoices.uploadedAt,
  createdAt: invoices.createdAt,
  issueDate: invoices.issueDate,
  issuedAt: invoices.issuedAt,
  dueDate: invoices.dueDate,
  notes: invoices.notes,
  customFields: invoices.customFields,
};
const scope = (userId: string) =>
  exists(
    db
      .select({ id: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, invoices.workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      ),
  );
type InvoiceTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function createInvoiceInTransaction(
  tx: InvoiceTx,
  userId: string,
  input: CreateInvoiceInput,
) {
  const [member] = await tx
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.workspaceId, input.workspaceId),
      ),
    )
    .for("share");
  if (!member) return null;
  const [business] = await tx
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .for("share");
  if (!business) return null;
  if (input.customerId) {
    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(
        and(
          eq(customers.id, input.customerId),
          eq(customers.workspaceId, input.workspaceId),
        ),
      )
      .for("share");
    if (!customer) return null;
  }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${input.workspaceId},92741))`,
  );
  const history = await tx
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      createdAt: invoices.createdAt,
      metadata: invoices.metadata,
    })
    .from(invoices)
    .where(eq(invoices.workspaceId, input.workspaceId));
  const clock = await tx.execute<{ today: string }>(
    sql`select current_date::text as today`,
  );
  const numbering = planInvoiceNumber(history, {
    sourceNumber: input.invoiceNumber,
    idempotencyKey: null,
    preserveOwnerNumber: true,
    today: clock[0]!.today,
  });
  const [row] = await tx
    .insert(invoices)
    .values({
      ...input,
      invoiceNumber: numbering.invoiceNumber,
      metadata: numbering.sourceInvoiceNumber
        ? { source_invoice_number: numbering.sourceInvoiceNumber }
        : {},
      ownerId: business.ownerId,
      lifecycleRiskVerified: true,
    })
    .returning(publicColumns);
  return row ?? null;
}

export const invoiceRepository = {
  async membership(userId: string, workspaceId: string) {
    const [member] = await db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.workspaceId, workspaceId),
        ),
      );
    return member ?? null;
  },
  async list(userId: string, filters: InvoiceFilters) {
    const customerJoin = and(
      eq(customers.id, invoices.customerId),
      eq(customers.workspaceId, invoices.workspaceId),
    );
    const today = sql`(current_timestamp at time zone coalesce(
      (select tz.name from ${workspaceSettings} s
        join pg_catalog.pg_timezone_names tz on tz.name = s.default_timezone
        where s.workspace_id = ${filters.workspaceId}), 'Asia/Kolkata'))::date`;
    const displayStatus = sql<ListedInvoice["displayStatus"]>`case
      when ${invoices.financialStatus} = 'void' then 'Void'
      when ${invoices.financialStatus} = 'cancelled' then 'Cancelled'
      when ${invoices.financialStatus} = 'paid' or ${invoices.amount} <= ${invoices.amountPaid} then 'Paid'
      when ${invoices.dueDate} < ${today} then
        case when ${invoices.financialStatus} = 'draft' then 'Draft' else 'Overdue' end
      when ${invoices.dueDate} = ${today} then 'Due today'
      else 'Open' end`;
    const filterStatus = {
      open: "Open",
      overdue: "Overdue",
      "due-today": "Due today",
      paid: "Paid",
    };
    const search =
      filters.search && `%${filters.search.replace(/[\\%_]/g, "\\$&")}%`;
    const where = and(
      eq(invoices.workspaceId, filters.workspaceId),
      scope(userId),
      isNull(invoices.deletedAt),
      filters.upcoming
        ? sql`${invoices.amount} > ${invoices.amountPaid}`
        : undefined,
      filters.upcoming && filters.upcoming !== "all"
        ? eq(displayStatus, filterStatus[filters.upcoming])
        : undefined,
      filters.ledgerStatus && filters.ledgerStatus !== "all"
        ? eq(displayStatus, filterStatus[filters.ledgerStatus])
        : undefined,
      search
        ? ilike(
            sql`concat_ws(' ', ${customers.name}, ${invoices.invoiceNumber}, ${customers.email})`,
            search,
          )
        : undefined,
    );
    return db.transaction(
      async (tx) => {
        const rows = await tx
          .select({
            ...publicColumns,
            customerName: customers.name,
            displayStatus,
          })
          .from(invoices)
          .leftJoin(customers, customerJoin)
          .where(where)
          .orderBy(
            filters.upcoming || filters.ledgerStatus
              ? sql`${invoices.dueDate} asc nulls last`
              : desc(invoices.createdAt),
            desc(invoices.id),
          )
          .limit(filters.pageSize)
          .offset((filters.page - 1) * filters.pageSize);
        const [total] = await tx
          .select({ n: count() })
          .from(invoices)
          .leftJoin(customers, customerJoin)
          .where(where);
        return { rows, total: total?.n ?? 0 };
      },
      { isolationLevel: "repeatable read" },
    );
  },
  async find(userId: string, id: string) {
    const [row] = await db
      .select(publicColumns)
      .from(invoices)
      .where(
        and(eq(invoices.id, id), scope(userId), isNull(invoices.deletedAt)),
      );
    return row ?? null;
  },
  async create(userId: string, input: CreateInvoiceInput) {
    return db.transaction((tx) =>
      createInvoiceInTransaction(tx, userId, input),
    );
  },
  async issue(userId: string, id: string) {
    return db.transaction(async (tx) => {
      const [invoice] = await tx
        .select(publicColumns)
        .from(invoices)
        .innerJoin(
          workspaces,
          and(
            eq(workspaces.id, invoices.workspaceId),
            eq(workspaces.ownerId, userId),
          ),
        )
        .innerJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, invoices.workspaceId),
            eq(workspaceMembers.userId, userId),
            eq(workspaceMembers.role, "owner"),
          ),
        )
        .where(
          and(
            eq(invoices.id, id),
            eq(invoices.ownerId, userId),
            isNull(invoices.deletedAt),
          ),
        )
        .for("update", { of: [invoices, workspaces, workspaceMembers] });
      if (!invoice) return null;
      if (invoice.issuedAt) return invoice;
      if (
        invoice.status !== "uploaded" ||
        !invoice.customerId ||
        ["void", "cancelled"].includes(invoice.financialStatus)
      )
        throw new ConflictError(
          "ISSUANCE_UNAVAILABLE",
          "An original and customer are required before recording issuance",
        );

      const [issued] = await tx
        .update(invoices)
        .set({
          issuedAt: sql`clock_timestamp()`,
          financialStatus:
            invoice.financialStatus === "draft"
              ? "sent"
              : invoice.financialStatus,
        })
        .where(eq(invoices.id, invoice.id))
        .returning(publicColumns);
      return issued;
    });
  },
  async reserveUpload(
    userId: string,
    id: string,
    input: InvoiceUploadInput,
    path: string,
  ) {
    return db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, id),
            scope(userId),
            isNull(invoices.deletedAt),
            eq(invoices.status, "pending_upload"),
          ),
        )
        .for("update");
      if (!current) return null;
      if (current.metadata.worker_private_original_pending === true)
        return null;
      if (
        current.fileSize !== null &&
        (current.fileSize !== input.size ||
          current.mimeType !== input.mimeType ||
          current.originalFileName !== input.fileName)
      )
        return null;
      const [row] = await tx
        .update(invoices)
        .set({
          filePath: path,
          originalFileName: input.fileName,
          fileSize: input.size,
          mimeType: input.mimeType,
        })
        .where(
          and(
            eq(invoices.id, id),
            scope(userId),
            isNull(invoices.deletedAt),
            eq(invoices.status, "pending_upload"),
          ),
        )
        .returning(publicColumns);
      return row ?? null;
    });
  },
  async finalize(userId: string, id: string) {
    const [row] = await db
      .update(invoices)
      .set({ status: "uploaded", uploadedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(invoices.id, id),
          scope(userId),
          isNull(invoices.deletedAt),
          eq(invoices.status, "pending_upload"),
          sql`coalesce(${invoices.metadata}->>'worker_private_original_pending','false') <> 'true'`,
        ),
      )
      .returning(publicColumns);
    return row ?? null;
  },
  async dueCleanup() {
    return db
      .select()
      .from(storageCleanup)
      .where(
        sql`${storageCleanup.notBefore}<=clock_timestamp() and not exists(select 1 from invoices i where ${storageCleanup.path}=i.owner_id::text||'/'||i.id::text||'.pdf')`,
      )
      .orderBy(storageCleanup.notBefore)
      .limit(10);
  },
  async finishCleanup(id: string) {
    await db
      .update(storageCleanup)
      .set({ notBefore: sql`clock_timestamp()+interval '3 hours'` })
      .where(eq(storageCleanup.id, id));
  },
};
