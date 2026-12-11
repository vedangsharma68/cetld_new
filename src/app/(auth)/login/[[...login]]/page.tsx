import { SignIn } from "@clerk/nextjs";
import Image from "next/image";
import "@/client/features/legacy-ui/legacy-ui.css";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";

export default function Login() {
  return (
    <div className="legacy-ui">
      <main className="auth">
        <section className="auth-story auth-brand-panel">
          <div className="brand">
            <Image src="/legacy-ui/favicon.svg" width={38} height={38} alt="" />
            cetld
          </div>
          <div className="auth-brand-content">
            <div className="auth-brand-copy">
              <p className="auth-brand-eyebrow">Receivables, resolved</p>
              <h1>Get it cetld.</h1>
              <p className="auth-brand-tagline">
                Less chasing. More getting paid.
              </p>
            </div>
            <div
              className="settlement-animation"
              role="img"
              aria-label="Invoice INV-1048 is outstanding. Payment arrives, the balance clears, and the invoice settles."
            >
              <div className="settlement-card" aria-hidden="true">
                <div className="settlement-card-head">
                  <span>
                    INVOICE <b>INV-1048</b>
                  </span>
                  <span className="settlement-chip">MORROW STUDIO</span>
                </div>
                <div className="settlement-amount">₹84,600</div>
                <div className="settlement-balance">
                  <span>Balance due</span>
                  <span className="settlement-balance-values">
                    <span className="balance-open">₹84,600</span>
                    <span className="balance-zero">₹0</span>
                  </span>
                </div>
                <div className="settlement-status">
                  <span className="status-indicator" />
                  <span className="status-open">Outstanding</span>
                  <span className="status-settled">
                    <span className="settlement-check">
                      <LegacyIcon name="check" />
                    </span>{" "}
                    Paid · Settled
                  </span>
                </div>
              </div>
              <div className="activity-ticker" aria-hidden="true">
                <span className="activity-ticker-item ticker-payment">
                  <i />
                  Payment received
                </span>
                <span className="activity-ticker-item ticker-followup">
                  <i />
                  Follow-up stopped
                </span>
                <span className="activity-ticker-item ticker-settled">
                  <i />
                  Invoice settled
                </span>
              </div>
            </div>
          </div>
          <footer className="auth-foot">
            <span>Built for better business.</span>
            <span>01 / A clear beginning</span>
          </footer>
        </section>
        <section className="auth-panel" aria-labelledby="sign-in-heading">
          <div className="auth-panel-inner">
            <div className="auth-box">
              <p className="eyebrow muted">Your business collections</p>
              <h2 id="sign-in-heading">Welcome back.</h2>
              <p className="muted">Your business is ready when you are.</p>
              <SignIn
                path="/login"
                signUpUrl="/signup"
                appearance={{
                  variables: {
                    colorPrimary: "#123b2e",
                    fontFamily: "inherit",
                    borderRadius: "0.625rem",
                  },
                  elements: {
                    rootBox: { width: "100%" },
                    cardBox: { width: "100%", boxShadow: "none" },
                    card: {
                      paddingInline: 0,
                      paddingTop: "1rem",
                      boxShadow: "none",
                      background: "transparent",
                    },
                    header: { display: "none" },
                  },
                }}
              />
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
