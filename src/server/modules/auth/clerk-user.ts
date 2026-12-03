import "server-only";
import type { User } from "@clerk/nextjs/server";
import { verifiedPrimaryEmail, type ClerkIdentity } from "./clerk-identity";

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
