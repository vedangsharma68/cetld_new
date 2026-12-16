import "server-only";
import { moneyUnits } from "@/shared/schemas/exact-money";
import type { InvoiceAccountingHandoff } from "./invoice-effects";
import type { AccountingBinding } from "./config";

type AccountingRow = {
  id: string;
  workspace_id: string;
  customer_id: string;
  invoice_number: string;
  total_amount: string;
  amount_paid: string;
  currency: string;
  issue_date: string;
  due_date: string;
  status: "draft";
  updated_at: string;
  automation_version: string;
};
export type ProtectedAccounting = {
  runNewZohoExportProtocol(input: {
    userId: string;
    workspaceId: string;
    row: AccountingRow;
    expectedConnection: Omit<AccountingBinding, "workspaceId">;
    invoice: {
      direction: "receivable";
      invoiceNumber: string;
      total: number;
      currency: string;
      invoiceDate: string;
      dueDate: string;
      clientName: string;
      clientPhone: string | null;
      clientEmail: string | null;
    };
  }): Promise<{
    originCaptured?: boolean;
    row?: Partial<Omit<AccountingRow, "total_amount" | "amount_paid">> & {
      total_amount?: string | number;
      amount_paid?: string | number;
      external_provider?: string;
      external_invoice_id?: string;
    };
    sync?: { status?: string; provider?: string; externalId?: string };
  } | null>;
};

export function protectedAccountingHandoff(
  accounting: ProtectedAccounting,
): InvoiceAccountingHandoff {
  return async (intent) => {
    const { workspaceId, accountId, epochId, region } = intent.binding;
    if (workspaceId !== intent.workspaceId || intent.hasStructuredAmounts)
      return "review";
    // This provider formats a single charge from the total. Hold originals
    // with tax, subtotal or line items until a precise provider mapping exists.
    const total = Number(intent.amount);
    const minor = moneyUnits(intent.amount);
    if (
      minor <= 0n ||
      !Number.isSafeInteger(Number(minor)) ||
      moneyUnits(String(total)) !== minor
    )
      return "review";
    const row: AccountingRow = {
      id: intent.invoiceId,
      workspace_id: workspaceId,
      customer_id: intent.customerId,
      invoice_number: intent.invoiceNumber,
      total_amount: intent.amount,
      amount_paid: "0.00",
      currency: intent.currency,
      issue_date: intent.issueDate,
      due_date: intent.dueDate,
      status: "draft",
      updated_at: intent.updatedAt,
      automation_version: intent.automationVersion,
    };
    const result = await accounting.runNewZohoExportProtocol({
      userId: intent.ownerId,
      workspaceId,
      expectedConnection: { accountId, epochId, region },
      row,
      invoice: {
        direction: "receivable",
        invoiceNumber: intent.invoiceNumber,
        total,
        currency: intent.currency,
        invoiceDate: intent.issueDate,
        dueDate: intent.dueDate,
        clientName: intent.customer.name,
        clientPhone: intent.customer.phone,
        clientEmail: intent.customer.email,
      },
    });
    const saved = result?.row;
    if (
      result?.originCaptured !== true ||
      result.sync?.status !== "synced" ||
      result.sync.provider !== "zoho_books" ||
      saved?.id !== row.id ||
      saved.workspace_id !== workspaceId ||
      saved.customer_id !== row.customer_id ||
      saved.invoice_number !== row.invoice_number ||
      saved.currency !== row.currency ||
      saved.status !== "draft" ||
      saved.issue_date !== row.issue_date ||
      saved.due_date !== row.due_date ||
      saved.external_provider !== "zoho_books" ||
      !result.sync.externalId ||
      saved.external_invoice_id !== result.sync.externalId ||
      saved.total_amount == null ||
      moneyUnits(String(saved.total_amount)) !== minor ||
      saved.amount_paid == null ||
      moneyUnits(String(saved.amount_paid)) !== 0n
    )
      return "review";
    return "verified";
  };
}
