import { X509Certificate } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import { supabasePostgresTls } from "@/shared/config/supabase-postgres-tls";

it("trusts the published Supabase root without weakening hostname verification", async () => {
  const certificate = new X509Certificate(supabasePostgresTls.ca);
  expect(certificate.ca).toBe(true);
  expect(certificate.fingerprint256).toBe(
    "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA",
  );
  const sql = postgres(
    "postgresql://fixture@aws-0-local.pooler.supabase.com:6543/postgres?sslmode=verify-full",
    { ssl: supabasePostgresTls },
  );
  try {
    expect(sql.options.host).toEqual(["aws-0-local.pooler.supabase.com"]);
    expect(sql.options.ssl).toEqual({
      ca: supabasePostgresTls.ca,
      rejectUnauthorized: true,
    });
  } finally {
    await sql.end();
  }
});
