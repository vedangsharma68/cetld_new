import { spawnSync } from "node:child_process";
import { hostedWebTarget } from "../../src/shared/config/hosted-target";

if (!hostedWebTarget(process.env))
  throw new Error(
    "This build requires the pinned Next Vercel and Supabase projects",
  );

const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
process.exitCode = build.status ?? 1;
