import { UserButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/lib/auth";
import { ForbiddenError, UnauthorizedError } from "@/server/lib/errors";
import { DashboardShell } from "./dashboard-shell";
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  try {
    await getSessionUser();
  } catch (error) {
    if (error instanceof UnauthorizedError) redirect("/login");
    if (!(error instanceof ForbiddenError)) throw error;
    return (
      <main className="mx-auto max-w-md space-y-4 px-6 py-16">
        <h1 className="text-3xl font-semibold">Account access unavailable</h1>
        <p>
          Check that your primary email is verified or contact your
          administrator.
        </p>
        <UserButton />
      </main>
    );
  }
  return <DashboardShell>{children}</DashboardShell>;
}
