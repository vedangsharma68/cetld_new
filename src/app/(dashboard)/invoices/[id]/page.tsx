import { InvoiceDetail } from "@/client/features/invoices/invoice-detail";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <InvoiceDetail id={(await params).id} />;
}
