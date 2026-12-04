import { SignIn } from "@clerk/nextjs";
import { Check } from "lucide-react";
import { LegacyBrand } from "@/client/components/legacy-brand";
import "./sign-in.css";

export default function Login() {
  return (
    <main className="cetld-sign-in">
      <section className="auth-brand-panel">
        <LegacyBrand />
        <div className="auth-brand-content">
          <div className="auth-brand-copy">
            <p className="auth-brand-eyebrow">Receivables, resolved</p>
            <h1>
              Send it.
              <br />
              Consider it booked.
            </h1>
            <p className="auth-brand-tagline">
              Less chasing. More getting paid.
            </p>
          </div>
          <div
            className="settlement-animation"
            role="img"
            aria-label="A sample invoice is outstanding. Payment arrives, the balance clears, and the invoice settles."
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
                    <Check size={12} />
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
      </section>
      <section className="cetld-auth-panel" aria-labelledby="sign-in-heading">
        <div className="cetld-auth-box">
          <p className="cetld-auth-eyebrow">Your business collections</p>
          <h2 id="sign-in-heading">Welcome back</h2>
          <p className="cetld-auth-intro">
            Your business is ready when you are.
          </p>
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
      </section>
    </main>
  );
}
