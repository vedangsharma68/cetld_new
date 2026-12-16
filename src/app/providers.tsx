"use client";
import { useAuth } from "@clerk/nextjs";
import { useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { createQueryClient } from "@/client/lib/query-client";
export function Providers({ children }: { children: React.ReactNode }) {
  const { sessionId } = useAuth();
  return (
    <SessionQueries key={sessionId ?? "signed-out"}>{children}</SessionQueries>
  );
}

function SessionQueries({ children }: { children: React.ReactNode }) {
  const [client] = useState(createQueryClient);
  return (
    <QueryClientProvider client={client}>
      {children}
      <Toaster richColors />
    </QueryClientProvider>
  );
}
