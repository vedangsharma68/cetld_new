import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { inviteCode } from "@/server/modules/auth/invite";
import { AcceptInvitation } from "./accept-invitation";

export default async function Invite({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  const code = inviteCode.safeParse((await searchParams).code);
  if (!code.success) redirect("/signup");

  const { sessionId } = await auth();
  const returnTo = "/invite?code=" + code.data;
  const redirectQuery = "?" + new URLSearchParams({ redirect_url: returnTo });
  return (
    <main className="mx-auto max-w-md space-y-6 px-6 py-14">
      <Link href="/" className="text-xl font-semibold">
        cetld
      </Link>
      <h1 className="text-3xl font-semibold">You’re invited</h1>
      <p>Use the email address that received this invitation.</p>
      {sessionId ? (
        <AcceptInvitation code={code.data} />
      ) : (
        <div className="flex gap-4">
          <Link className="underline" href={"/login" + redirectQuery}>
            Sign in
          </Link>
          <Link className="underline" href={"/signup" + redirectQuery}>
            Create an account
          </Link>
        </div>
      )}
    </main>
  );
}
