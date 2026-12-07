import { InvoicePage } from "@/client/features/invoices/invoice-page";

export default async function Invoices({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const { workspaceId } = await searchParams;
  return <InvoicePage initialWorkspaceId={workspaceId} />;
}
