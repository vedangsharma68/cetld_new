"use client";

import { SignUp } from "@clerk/nextjs";
import { useState } from "react";
import { LegacyAuthShell } from "@/client/features/legacy-ui/auth-shell";
import { legacyClerkAppearance } from "@/client/features/legacy-ui/clerk-appearance";

export default function Signup() {
  const [businessName, setBusinessName] = useState("");
  return (
    <LegacyAuthShell
      title="Your business starts here"
      description="Verify your email to create your own business workspace."
    >
      <div className="auth-form">
        <label className="field">
          Business name (optional)
          <input
            maxLength={160}
            value={businessName}
            onChange={(event) => setBusinessName(event.target.value)}
          />
        </label>
      </div>
      <SignUp
        path="/signup"
        signInUrl="/login"
        appearance={legacyClerkAppearance}
        unsafeMetadata={{ businessName }}
      />
    </LegacyAuthShell>
  );
}
