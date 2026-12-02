import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/modules/workers/schema.ts",
  out: "./src/server/modules/workers/migrations",
});
