import { SignIn } from "@clerk/nextjs";
import Link from "next/link";

export default function Login() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center gap-6 px-6 py-16">
      <Link href="/" className="text-xl font-semibold">
        cetld
      </Link>
      <h1 className="text-3xl font-semibold">Welcome back</h1>
      <SignIn path="/login" signUpUrl="/signup" />
    </main>
  );
}
