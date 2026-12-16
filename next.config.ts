import type { NextConfig } from "next";
const offlineOcrFiles = [
  "./vendor/tessdata/eng.traineddata",
  "./node_modules/tesseract.js/src/**/*",
  "./node_modules/tesseract.js-core/**/*",
  "./node_modules/bmp-js/**/*",
  "./node_modules/wasm-feature-detect/**/*",
];
const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: [
    "@napi-rs/canvas",
    "tesseract.js",
    "tesseract.js-core",
  ],
  outputFileTracingIncludes: {
    "/api/internal/hosted-whatsapp": offlineOcrFiles,
    "/api/v1/invoices/photo-review": offlineOcrFiles,
  },
  async redirects() {
    return [
      { source: "/app/index.html", destination: "/app", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  experimental: { serverActions: { bodySizeLimit: "1mb" } },
};
export default config;
