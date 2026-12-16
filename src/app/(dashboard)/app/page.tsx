import { redirect } from "next/navigation";
import OverviewPage from "@/client/features/overview/overview-page";

export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { page } = await searchParams;
  if (typeof page === "string" && page.toLowerCase() === "connections") {
    redirect("/connections");
  }
  return <OverviewPage />;
}
