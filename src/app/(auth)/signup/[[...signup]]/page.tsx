"use client";

import { SignUp } from "@clerk/nextjs";
import Link from "next/link";
import { useState } from "react";

export default function Signup() {
  const [businessName, setBusinessName] = useState("");
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center gap-6 px-6 py-16">
      <Link href="/" className="text-xl font-semibold">
        cetld
      </Link>
      <h1 className="text-3xl font-semibold">Your business starts here</h1>
      <p className="w-full max-w-sm text-sm">
        Verify your email to create your own business workspace.
      </p>
      <label className="w-full max-w-sm space-y-1 text-sm font-medium">
        <span>Business name (optional)</span>
        <input
          className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2"
          maxLength={160}
          value={businessName}
          onChange={(event) => setBusinessName(event.target.value)}
        />
      </label>
      <SignUp
        path="/signup"
        signInUrl="/login"
        unsafeMetadata={{ businessName }}
      />
    </main>
  );
}
