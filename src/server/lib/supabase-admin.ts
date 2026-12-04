import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getEnv } from "@/env";
const env = getEnv();
export function createStorageAdmin(
  url: string,
  key: string,
  fetchImpl?: typeof fetch,
) {
  return createClient(url, key, {
    ...(fetchImpl ? { global: { fetch: fetchImpl } } : {}),
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
export const supabaseAdmin = createStorageAdmin(
  env.SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
);
