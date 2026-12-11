import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { LegacyIntro } from "@/client/features/legacy-ui/legacy-intro";

export default function ConnectionsPage() {
  return (
    <>
      <LegacyIntro
        title="Connections"
        description="Your accounting, connected."
      />
      <section className="panel" aria-label="Accounting connections">
        <div className="integration">
          <span className="integration-icon">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="integration-logo"
              src="/legacy-ui/zoho-logo.svg"
              alt=""
              loading="lazy"
              decoding="async"
            />
          </span>
          <div>
            <h3>Zoho Books</h3>
            <p>Customers, invoices &amp; payments.</p>
            <p className="zoho-ledger-retention-note">
              Changing organizations keeps all imported invoices. Invoices from
              the previous organization are not automatically archived or
              deleted. Review before follow-ups.
            </p>
          </div>
          <div className="integration-controls">
            <span className="tag">Unavailable</span>
            <button type="button" className="btn small" disabled>
              Check connection
            </button>
            <button
              type="button"
              className="btn small primary"
              aria-label="Connect Zoho Books"
              disabled
            >
              Connect
            </button>
          </div>
        </div>
        <div className="integration">
          <span className="integration-icon">
            <LegacyIcon name="wallet" />
          </span>
          <div>
            <h3>QuickBooks</h3>
            <p>
              Read-only customers, invoices &amp; payments. No accounting writes
              or reminders.
            </p>
          </div>
          <div className="integration-controls">
            <span className="tag">Unavailable</span>
            <button
              type="button"
              className="btn small primary"
              aria-label="Connect QuickBooks"
              disabled
            >
              Connect
            </button>
          </div>
        </div>
        <div className="integration">
          <span className="integration-icon">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="integration-logo tally-logo"
              src="/legacy-ui/tallyprime-logo.svg"
              alt=""
              loading="lazy"
              decoding="async"
            />
          </span>
          <div>
            <h3>TallyPrime</h3>
            <p>Customer ledgers &amp; sales invoices · CSV or XML</p>
          </div>
          <div className="integration-controls">
            <span className="tag">Unavailable</span>
            <button type="button" className="btn small primary" disabled>
              Import from Tally
            </button>
          </div>
        </div>
      </section>
      <div className="quiet-strip">
        <LegacyIcon name="shield" /> Accounting connections and imports are
        unavailable in this preview.
      </div>
    </>
  );
}
