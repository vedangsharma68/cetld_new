"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "@/client/queries/query-keys";
import { UserButton } from "@clerk/nextjs";

export function AcceptInvitation({ code }: { code: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function accept() {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/v1/invites/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!response.ok) {
        setError(
          response.status === 404
            ? "This invitation is unavailable for your account."
            : "Unable to accept the invitation. Please try again.",
        );
        return;
      }
      await queryClient.invalidateQueries({ queryKey: qk.workspaces.all });
      const { data } = (await response.json()) as {
        data: { workspaceId: string | null };
      };
      const query = data.workspaceId
        ? "?" + new URLSearchParams({ workspaceId: data.workspaceId })
        : "";
      router.replace("/customers" + query);
    } catch {
      setError("Unable to accept the invitation. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <button
          type="button"
          disabled={pending}
          onClick={accept}
          className="rounded-lg bg-slate-900 px-4 py-3 text-white"
        >
          {pending ? "Accepting…" : "Accept invitation"}
        </button>
        <UserButton />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
