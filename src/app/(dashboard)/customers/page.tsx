import { CustomersPage } from "@/client/features/customers/customers-page";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string }>;
}) {
  return (
    <CustomersPage initialWorkspaceId={(await searchParams).workspaceId} />
  );
}
