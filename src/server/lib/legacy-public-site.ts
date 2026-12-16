import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const legacyAuthScript =
  '<script type="module" src="/auth-redirect.js"></script>';

export async function legacyPublicPage(
  file: "index.html" | "privacy/index.html" | "terms/index.html",
) {
  const document = await readFile(join(process.cwd(), file), "utf8");
  return new Response(document.replace(legacyAuthScript, ""), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

const assetTypes = {
  "site.css": "text/css",
  "hero-rotation.js": "text/javascript",
} as const;

export async function legacyPublicAsset(file: keyof typeof assetTypes) {
  const body = await readFile(join(process.cwd(), file), "utf8");
  return new Response(body, {
    headers: { "Content-Type": assetTypes[file] + "; charset=utf-8" },
  });
}
