import { expect, it } from "vitest";
import { verifiedPrimaryEmail } from "@/server/modules/auth/clerk-identity";
import { providerDisplayName } from "@/shared/schemas/provider-name";

it("uses and normalizes only the verified primary address", () => {
  const addresses = [
    { id: "secondary", email: "secondary@example.test", status: "verified" },
    { id: "primary", email: " PRIMARY@example.test ", status: "verified" },
  ];
  expect(verifiedPrimaryEmail(addresses, "primary")).toBe(
    "primary@example.test",
  );
  expect(verifiedPrimaryEmail(addresses, null)).toBeNull();
  expect(
    verifiedPrimaryEmail(
      addresses.map((a) => ({ ...a, status: "unverified" })),
      "primary",
    ),
  ).toBeNull();
  expect(
    verifiedPrimaryEmail(
      [{ id: "primary", email: "malformed", status: "verified" }],
      "primary",
    ),
  ).toBeNull();
});

it.each([undefined, null, "", "   "])(
  "uses a safe fallback display name for %j",
  (name) => {
    expect(providerDisplayName(name)).toBe("New member");
  },
);

it("trims provider names and keeps complete Unicode characters within the profile limit", () => {
  expect(providerDisplayName("  世界  ")).toBe("世界");
  expect(providerDisplayName("😀".repeat(180))).toBe("😀".repeat(160));
});
