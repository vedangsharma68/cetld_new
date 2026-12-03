import { UserButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/lib/auth";
import { ForbiddenError, UnauthorizedError } from "@/server/lib/errors";
import Link from "next/link";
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
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white px-6 py-4">
        <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-6">
          <Link href="/" className="mr-auto text-xl font-semibold">
            cetld
          </Link>
          <Link href="/customers">Customers</Link>
          <Link href="/invoices">Invoices</Link>
          <Link href="/settings">Settings</Link>
          <UserButton />
          <span className="rounded-full bg-amber-50 px-3 py-1 text-xs text-amber-900">
            Migration preview
          </span>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl p-6 md:p-10">{children}</main>
    </div>
  );
}
