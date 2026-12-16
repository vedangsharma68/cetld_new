import { ConversationsPage } from "@/client/features/conversations/conversations-page";

export default async function Conversations({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const { workspaceId } = await searchParams;
  return (
    <ConversationsPage
      key={typeof workspaceId === "string" ? workspaceId : undefined}
      initialWorkspaceId={
        typeof workspaceId === "string" ? workspaceId : undefined
      }
    />
  );
}
