import "server-only";
import type { User } from "@clerk/nextjs/server";
import { z } from "zod";

export type ClerkIdentity = {
  id: string;
  updatedAt: number;
  email: string | null;
  name: string;
  externalId: string | null;
  banned: boolean;
  businessName?: unknown;
};

export function verifiedPrimaryEmail(
  addresses: { id: string; email: string; status?: string | null }[],
  primaryId: string | null,
) {
  const primary = addresses.find(({ id }) => id === primaryId);
  if (primary?.status !== "verified") return null;
  return z.email().safeParse(primary.email.trim().toLowerCase()).data ?? null;
}

export function fromClerkUser(user: User): ClerkIdentity {
  return {
    id: user.id,
    email: verifiedPrimaryEmail(
      user.emailAddresses.map((address) => ({
        id: address.id,
        email: address.emailAddress,
        status: address.verification?.status,
      })),
      user.primaryEmailAddressId,
    ),
    name: [user.firstName, user.lastName].filter(Boolean).join(" "),
    externalId: user.externalId,
    banned: user.banned,
    updatedAt: user.updatedAt,
    businessName: user.unsafeMetadata?.businessName,
  };
}

export async function getClerkIdentity(userId: string): Promise<ClerkIdentity> {
  const { clerkClient } = await import("@clerk/nextjs/server");
  const clerk = await clerkClient();
  return fromClerkUser(await clerk.users.getUser(userId));
}
