// Keep the standalone Next.js smoke command on the shared framework consumer test.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./test-framework-package.mjs", import.meta.url));
execFileSync(process.execPath, [fixture, "next", ...process.argv.slice(2)], { stdio: "inherit" });
