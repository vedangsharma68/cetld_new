import { sign } from "node:crypto";
import type { Page } from "@playwright/test";

const origin = "http://localhost:3107";
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export function fixtureSession(userId = "user_fixture_owner", azp = origin) {
  const key = process.env.CETLD_FIXTURE_SESSION_KEY;
  if (!key) throw Error("Run with the migration Playwright config");
  const iat = Math.floor(Date.now() / 1000);
  const jwt =
    encode({ alg: "RS256", typ: "JWT", cat: "cl_B7d4PD111AAA" }) +
    "." +
    encode({
      sub: userId,
      sid: "sess_fixture_" + userId,
      iss: "https://clerk.cetld.invalid",
      azp,
      iat,
      nbf: iat - 5,
      exp: iat + 300,
      sts: "active",
    });
  return {
    token:
      jwt +
      "." +
      sign("RSA-SHA256", Buffer.from(jwt), key).toString("base64url"),
    iat,
  };
}

export async function blockFixtureClerkFrontend(page: Page) {
  await page.route("https://clerk.cetld.invalid/**", (route) => route.abort());
}

export async function signInFixture(page: Page, userId?: string) {
  await blockFixtureClerkFrontend(page);
  const { token, iat } = fixtureSession(userId);
  await page.context().addCookies([
    { name: "__session", value: token, url: origin },
    { name: "__client_uat", value: String(iat), url: origin },
  ]);
  await page.goto("/customers");
}
