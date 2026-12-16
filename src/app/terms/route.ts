import { legacyPublicPage } from "@/server/lib/legacy-public-site";

export const dynamic = "force-static";

export function GET() {
  return legacyPublicPage("terms/index.html");
}
