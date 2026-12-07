import { test, expect } from "@playwright/test";
import { fixtureSession } from "./clerk-session";

test("a tampered session or a session from the wrong authorized party receives 401", async ({
  request,
}) => {
  const { token } = fixtureSession();
  const [header, claims, signature] = token.split(".");
  const changedClaim = Buffer.from(
    JSON.stringify({
      ...JSON.parse(Buffer.from(claims, "base64url").toString()),
      sub: "user_fixture_foreign",
    }),
  ).toString("base64url");
  for (const bearer of [
    header + "." + changedClaim + "." + signature,
    fixtureSession("user_fixture_owner", "https://untrusted.invalid").token,
  ]) {
    const response = await request.get("/api/v1/workspaces", {
      headers: { authorization: "Bearer " + bearer },
    });
    expect(response.status()).toBe(401);
  }
});

test("a banned app user receives 403 on an otherwise valid Clerk session", async ({
  request,
}) => {
  const response = await request.get("/api/v1/workspaces", {
    headers: {
      authorization: "Bearer " + fixtureSession("user_fixture_banned").token,
    },
  });
  expect(response.status()).toBe(403);
});
