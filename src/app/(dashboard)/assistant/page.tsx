import Link from "next/link";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { invoiceFiltersSchema } from "@/shared/schemas/invoices.schema";

const suggestions = [
  ["What needs my attention today?", "Today’s priorities"],
  ["Which invoices are most overdue?", "Overdue invoices"],
  ["Who owes us the most?", "Top balances"],
  ["Summarize collections this month.", "Monthly collections"],
  ["What should I follow up on next?", "Next follow-up"],
] as const;

export default async function AssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const { workspaceId } = await searchParams;
  const workspace =
    invoiceFiltersSchema.shape.workspaceId.safeParse(workspaceId);
  return (
    <section className="assistant-shell" aria-labelledby="assistant-title">
      <header className="assistant-head">
        <div>
          <span className="assistant-kicker">Business assistant</span>
          <h2 id="assistant-title">Cetld Assistant</h2>
        </div>
        <div className="assistant-head-actions">
          <span className="assistant-presence">Chat unavailable</span>
        </div>
      </header>
      <div className="assistant-thread" id="assistant-thread">
        <div className="assistant-empty">
          <span className="assistant-mark">
            <LegacyIcon name="assistant" />
          </span>
          <h1>What needs attention?</h1>
          <p>Answers from your invoices, payments &amp; customers.</p>
          <div className="assistant-suggestions">
            {suggestions.map(([prompt, label]) => (
              <button type="button" key={prompt} aria-label={prompt} disabled>
                <span>{label}</span>
                <LegacyIcon name="arrow" />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="assistant-compose-wrap">
        <div className="assistant-composer">
          <Link
            href={{
              pathname: "/invoices",
              query: workspace.success
                ? { workspaceId: workspace.data }
                : undefined,
              hash: "new-invoice",
            }}
            className="assistant-attach"
            aria-label="Review an invoice photo"
            title="Review an invoice photo"
          >
            <LegacyIcon name="invoice" />
          </Link>
          <label className="sr-only" htmlFor="assistant-input">
            Ask Cetld Assistant
          </label>
          <textarea
            id="assistant-input"
            name="message"
            rows={1}
            maxLength={4000}
            placeholder="Ask Cetld…"
            disabled
          />
          <button
            type="button"
            className="assistant-send"
            aria-label="Send message"
            disabled
          >
            <LegacyIcon name="arrow" />
          </button>
        </div>
        <div className="assistant-compose-note">
          Web chat is unavailable in this preview. Use the attachment icon to
          review an invoice photo.
        </div>
      </div>
    </section>
  );
}
