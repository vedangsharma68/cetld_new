import { generateKeyPairSync } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

// Use a fresh key for each test run. Clerk's middleware and auth() verify these
// sessions through the normal SDK path with a local public key.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.CETLD_FIXTURE_SESSION_KEY ??= privateKey;

export default defineConfig({
  testDir: "tests/migration/e2e",
  fullyParallel: false,
  use: { baseURL: "http://localhost:3107", trace: "retain-on-failure" },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { executablePath: process.env.CETLD_TEST_CHROMIUM },
      },
    },
  ],
  webServer: [
    {
      command: "node tests/migration/e2e/clerk-backend-fixture.mjs",
      url: "http://127.0.0.1:3108/health",
      reuseExistingServer: false,
    },
    {
      command: "npm run start -- --hostname localhost --port 3107",
      url: "http://localhost:3107",
      reuseExistingServer: false,
      env: {
        DATABASE_URL:
          process.env.DATABASE_URL ??
          "postgresql://fixture@127.0.0.1:6543/postgres",
        DIRECT_URL: "postgresql://fixture@127.0.0.1:5432/postgres",
        SUPABASE_URL: "http://127.0.0.1:54321",
        SUPABASE_SERVICE_ROLE_KEY: "synthetic-test-only",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:
          "pk_live_Y2xlcmsuY2V0bGQuaW52YWxpZCQ",
        CLERK_SECRET_KEY: "sk_live_synthetic_clerk_bundle_only",
        CLERK_JWT_KEY: publicKey,
        CLERK_API_URL: "http://127.0.0.1:3108",
        APP_URL: "http://localhost:3107",
        APP_ENV: "test",
        LOG_LEVEL: "silent",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
