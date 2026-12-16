import { invoicesApi } from "@/client/api/invoices.api";
import type {
  InvoiceFilters,
  ListedInvoice,
} from "@/shared/schemas/invoices.schema";
import { invoiceBalance } from "@/client/features/legacy-ui/invoice-balance";

function csvCell(value: unknown) {
  const text = String(value ?? "");
  const safe = /^\s*[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function exportInvoiceList(filters: InvoiceFilters) {
  const rows: ListedInvoice[] = [];
  let page = 1;
  let total = 0;
  do {
    const response = await invoicesApi.list({
      ...filters,
      page,
      pageSize: 100,
    });
    rows.push(...response.data);
    total = response.meta.total;
    if (!response.data.length) break;
    page++;
  } while (rows.length < total);
  const cells = [
    [
      "Invoice",
      "Client",
      "Due date",
      "Currency",
      "Total",
      "Paid",
      "Balance",
      "Status",
    ],
    ...rows.map((row) => [
      row.invoiceNumber,
      row.customerName,
      row.dueDate,
      row.currency,
      row.amount,
      row.amountPaid,
      invoiceBalance(row),
      row.displayStatus,
    ]),
  ];
  const url = URL.createObjectURL(
    new Blob(
      ["\uFEFF", cells.map((row) => row.map(csvCell).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  const file = document.createElement("a");
  file.href = url;
  file.download = `cetld-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
  file.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
