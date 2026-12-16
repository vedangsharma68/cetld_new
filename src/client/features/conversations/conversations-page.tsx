"use client";

import { useState } from "react";
import { PageHeader } from "@/client/components/common/page-header";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import {
  useConversations,
  usePauseReminders,
} from "@/client/queries/conversations.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import type { ConversationEntry } from "@/shared/schemas/conversations.schema";
import "./conversations.css";

const labels: Record<string, string> = {
  queued: "Queued",
  approved: "Approved · awaiting queue",
  blocked: "Blocked",
  handoff: "May still arrive",
  ambiguous: "Delivery uncertain · may still arrive",
  accepted: "Accepted by Meta",
  failed: "Failed",
  delivered: "Delivered",
  read: "Read",
};

function ThreadHistory({ workspaceId }: { workspaceId: string }) {
  const query = useConversations(workspaceId);
  const pause = usePauseReminders(workspaceId);
  const [recipient, setRecipient] = useState("");

  return (
    <section className="cetld-detail-panel" aria-labelledby="whatsapp-messages">
      <header className="cetld-inbox-heading">
        <h2 id="whatsapp-messages">WhatsApp messages</h2>
        <p>
          Received messages, bot replies, and delivery status for this business.
        </p>
      </header>
      {pause.data && (
        <p role="status" className="cetld-inbox-note">
          Future reminders are paused.
          {pause.data.mayStillArrive &&
            " A reminder already in progress may still arrive."}
        </p>
      )}
      <QueryBoundary query={query}>
        {({ pages }) => {
          const entries = new Map<string, ConversationEntry>();
          for (const page of pages) {
            for (const entry of page.entries)
              entries.set(entry.direction + entry.id, entry);
          }
          const threads = new Map<string, ConversationEntry[]>();
          for (const entry of entries.values()) {
            const previous = threads.get(entry.recipientId) ?? [];
            previous.push(entry);
            threads.set(entry.recipientId, previous);
          }
          const active = threads.has(recipient)
            ? recipient
            : threads.keys().next().value;
          const messages = active ? threads.get(active) : undefined;
          return (
            <>
              {messages ? (
                <div className="cetld-inbox">
                  <nav
                    aria-label="WhatsApp conversations"
                    className="cetld-inbox-list"
                  >
                    {[...threads].map(([id, [latest]]) => (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={id === active}
                        onClick={() => setRecipient(id)}
                      >
                        <strong>{latest!.name}</strong>
                        <small>{latest!.phone}</small>
                      </button>
                    ))}
                  </nav>
                  <section
                    aria-label="WhatsApp message history"
                    className="cetld-inbox-thread"
                  >
                    <h3>{messages[0]!.name}</h3>
                    <ol>
                      {[...messages].reverse().map((entry) => (
                        <li
                          key={entry.direction + entry.id}
                          data-direction={entry.direction}
                        >
                          <p>
                            {entry.kind === "reminder" && (
                              <strong className="block">
                                Invoice reminder
                              </strong>
                            )}
                            {entry.body ??
                              (entry.kind === "reminder"
                                ? "Invoice reminder"
                                : "Bot reply")}
                          </p>
                          <small>
                            {entry.direction === "inbound"
                              ? "Received"
                              : (labels[entry.status] ?? "Status unavailable")}
                            {" · "}
                            <time dateTime={entry.occurredAt}>
                              {new Date(entry.occurredAt).toLocaleString(
                                "en-IN",
                              )}
                            </time>
                          </small>
                          {entry.kind === "reminder" &&
                            entry.invoiceId &&
                            [
                              "approved",
                              "queued",
                              "handoff",
                              "accepted",
                              "ambiguous",
                            ].includes(entry.status) && (
                              <button
                                type="button"
                                className="mt-2 block underline"
                                disabled={pause.isPending}
                                onClick={() => pause.mutate(entry.invoiceId!)}
                              >
                                Pause reminders
                              </button>
                            )}
                        </li>
                      ))}
                    </ol>
                  </section>
                </div>
              ) : (
                <p className="cetld-inbox-note">
                  No WhatsApp messages have been recorded for this business yet.
                </p>
              )}
              {query.hasNextPage && (
                <button
                  type="button"
                  className="cetld-inbox-note underline"
                  disabled={query.isFetchingNextPage}
                  onClick={() => {
                    void query.fetchNextPage();
                  }}
                >
                  Load older messages
                </button>
              )}
              <p className="cetld-inbox-note">
                Delivery is confirmed when WhatsApp reports Delivered or Read.
              </p>
            </>
          );
        }}
      </QueryBoundary>
    </section>
  );
}

export function ConversationsPage({
  initialWorkspaceId,
}: {
  initialWorkspaceId?: string;
}) {
  const workspaces = useWorkspaces();
  const [selected, select] = useState(initialWorkspaceId ?? "");
  return (
    <>
      <PageHeader
        title="Conversations"
        description="Messages & delivery status."
      />
      <QueryBoundary query={workspaces}>
        {(rows) => {
          const businesses = rows.filter((item) => item.canManageLifecycle);
          const workspaceId =
            businesses.find((item) => item.id === selected)?.id ??
            businesses[0]?.id;
          if (
            initialWorkspaceId &&
            selected === initialWorkspaceId &&
            !businesses.some((item) => item.id === initialWorkspaceId)
          ) {
            return <p>This business is unavailable.</p>;
          }
          if (!workspaceId)
            return (
              <p>Conversation history is available to the business owner.</p>
            );
          return (
            <>
              {businesses.length > 1 && (
                <label className="mb-4 flex flex-wrap items-center gap-3 text-sm">
                  Business
                  <select
                    className="min-w-0 max-w-full rounded border border-[#dce4dc] bg-white p-2"
                    value={workspaceId}
                    onChange={(event) => select(event.target.value)}
                  >
                    {businesses.map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <ThreadHistory key={workspaceId} workspaceId={workspaceId} />
            </>
          );
        }}
      </QueryBoundary>
    </>
  );
}
