import Link from "next/link";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { LegacyIntro } from "@/client/features/legacy-ui/legacy-intro";

export default function PaymentsPage() {
  return (
    <>
      <LegacyIntro
        title="Payments"
        description="Record received payments · Cetld does not move money."
      />
      <section className="panel" aria-labelledby="payment-history-heading">
        <div className="panel-head">
          <h2 className="icon-heading" id="payment-history-heading">
            <LegacyIcon name="wallet" />
            Payment history
          </h2>
          <Link href="/invoices" className="btn small">
            Find an invoice <LegacyIcon name="arrow" />
          </Link>
        </div>
        <div className="empty">
          <LegacyIcon name="wallet" />
          <h3>Payment history unavailable</h3>
          <p>Invoice → Record payment when money arrives.</p>
          <Link href="/invoices" className="btn primary">
            View invoices
          </Link>
        </div>
      </section>
    </>
  );
}
