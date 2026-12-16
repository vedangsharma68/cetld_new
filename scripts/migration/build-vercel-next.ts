import { spawnSync } from "node:child_process";
import { nextVercelTarget } from "../../src/shared/config/hosted-target";

if (!nextVercelTarget(process.env))
  throw new Error(
    "This build requires the pinned Next Vercel and Supabase projects",
  );

const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
process.exitCode = build.status ?? 1;
