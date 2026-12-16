import { legacyPublicAsset } from "@/server/lib/legacy-public-site";

export const dynamic = "force-static";

export function GET() {
  return legacyPublicAsset("hero-rotation.js");
}
