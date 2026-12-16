import { ClerkFailed, ClerkLoading, SignIn } from "@clerk/nextjs";
import { LegacyAuthShell } from "@/client/features/legacy-ui/auth-shell";
import { legacyClerkAppearance } from "@/client/features/legacy-ui/clerk-appearance";

export default function Login() {
  return (
    <LegacyAuthShell
      title="Welcome back."
      description="Your business is ready when you are."
    >
      <ClerkLoading>
        <p className="notice" role="status">
          Opening secure sign-in…
        </p>
      </ClerkLoading>
      <ClerkFailed>
        <p className="notice" role="alert">
          Secure sign-in could not load. Check your connection and reload.
        </p>
      </ClerkFailed>
      <SignIn
        path="/login"
        signUpUrl="/signup"
        appearance={legacyClerkAppearance}
      />
    </LegacyAuthShell>
  );
}
