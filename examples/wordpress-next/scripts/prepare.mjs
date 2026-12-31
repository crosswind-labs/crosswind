import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createWordPressDelivery } from "@crosswindcss/cloud/delivery";
import { prepareFallback } from "@crosswindcss/cloud/fallback";
import { createTransport } from "@crosswindcss/cloud/frontend";
import { settings } from "../crosswind.config.mjs";

const config = settings();
const build = { transport: config.transport, id: randomUUID() };
await mkdir(".crosswind", { recursive: true });
if (config.transport === "source") {
  // The off switch always runs stock Tailwind against the whole source tree.
  execFileSync(
    process.execPath,
    [
      "node_modules/tailwindcss/lib/cli.js",
      "-c",
      "source.cjs",
      "-i",
      "input.css",
      "-o",
      ".crosswind/source.css",
      "--minify",
    ],
    { stdio: "inherit" },
  );
  const css = await readFile(".crosswind/source.css");
  const name = createHash("sha256").update(css).digest("hex");
  build.href = `/source/${name}.css`;
  await mkdir("public/source", { recursive: true });
  await writeFile("public" + build.href, css);
} else {
  build.fallback = await prepareFallback({
    delivery: createWordPressDelivery(config),
    readManifest: createTransport(config).readManifest,
  });
}
await writeFile(".crosswind/build.json", JSON.stringify(build));
