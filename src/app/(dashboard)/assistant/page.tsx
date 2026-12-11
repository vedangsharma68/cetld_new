import { AssistantInsightsPage } from "@/client/features/assistant/assistant-insights-page";
export default async function AssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const { workspaceId } = await searchParams;
  return (
    <AssistantInsightsPage
      key={typeof workspaceId === "string" ? workspaceId : ""}
      requestedWorkspace={
        typeof workspaceId === "string" ? workspaceId : undefined
      }
    />
  );
}
