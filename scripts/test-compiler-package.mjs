// Prepare in one installed application, then run in a second one after deleting the first.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installAdapter, packPackage } from "./fixtures/packages.mjs";

const dir = await mkdtemp(join(tmpdir(), "crosswind-compiler-packages-"));
const author = join(dir, "author");
const runtime = join(author, "src");
const consumer = join(dir, "consumer");
try {
  // Resolve one coherent set of registry metadata without updating the user's cache.
  process.env.npm_config_cache ??= join(dir, "npm-cache");
  const packages = {};
  for (const name of ["compiler", "host", "cloak", "publisher", "protocol", "cms", "cloud"])
    packages[name] = await packPackage(name, dir);
  const { compiler, host, cloak, publisher, protocol, cms, cloud } = packages;
  await mkdir(runtime, { recursive: true });
  await mkdir(join(author, "dist"));
  await installAdapter(author, compiler, [protocol], ["tailwindcss@4.3.5"]);
  // Only the runtime's own installation contains the CMS selector.
  await installAdapter(runtime, cms, [cloud, protocol]);
  await writeFile(
    join(runtime, "runtime.cjs"),
    `
const { createSelector } = require("@crosswindcss/cms/selector");
exports.config = require("./tailwind.config.cjs");
const select = createSelector({ coverage: "strict", baseEntries: ["shell"], entries: { page: "page", hero: "hero" } });
exports.select = async (snapshot) => select(snapshot);
`,
  );
  await writeFile(
    join(runtime, "tailwind.config.cjs"),
    'module.exports = { theme: { extend: { spacing: { hero: "37px" } } } };\n',
  );
  await writeFile(join(author, "input.css"), "@tailwind base;\n@tailwind utilities;\n");
  await writeFile(
    join(author, "catalog.json"),
    JSON.stringify({
      schema_version: 1,
      entries: {
        shell: { candidates: ["flex"] },
        page: { candidates: ["italic"] },
        hero: { candidates: ["p-hero"] },
        unused: { candidates: ["bg-red-500"] },
      },
    }),
  );
  const run = (...args) =>
    execFileSync(join(author, "node_modules/.bin/crosswind-compiler"), args, {
      cwd: author,
      stdio: "inherit",
    });
  run(
    "artifact",
    "--catalog",
    "catalog.json",
    "--runtime",
    "src/runtime.cjs",
    "--css",
    "input.css",
    "--site",
    "demo",
    "--release",
    "r1",
    "--output",
    "dist/input.json",
  );
  await writeFile(
    join(runtime, "runtime-v4.cjs"),
    `
    const { createSelector } = require("@crosswindcss/cms/selector");
    exports.select = createSelector({ coverage: "strict", baseEntries: ["shell"], entries: { page: "page", hero: "hero" } });
  `,
  );
  await writeFile(join(runtime, "theme.css"), "@theme { --spacing-hero: 37px; }");
  await writeFile(
    join(runtime, "plugin.cjs"),
    `
    const plugin = require("tailwindcss/plugin");
    module.exports = plugin(({ addBase }) => addBase({ ".packed": { display: "flex" } }));
  `,
  );
  await writeFile(
    join(runtime, "v4.css"),
    '@import "tailwindcss" source(none);\n@import "./theme.css";\n@plugin "./plugin.cjs";',
  );
  run(
    "artifact",
    "--catalog",
    "catalog.json",
    "--runtime",
    "src/runtime-v4.cjs",
    "--css",
    "src/v4.css",
    "--tailwind",
    "4.3.5",
    "--site",
    "demo",
    "--release",
    "r4",
    "--output",
    "dist/input-v4.json",
  );
  await rm(runtime, { recursive: true });
  run(
    "prepare",
    "--file",
    "dist/input-v4.json",
    "--lockfile",
    "package-lock.json",
    "--output",
    "dist/release-v4.json",
  );
  run(
    "prepare",
    "--file",
    "dist/input.json",
    "--lockfile",
    "package-lock.json",
    "--output",
    "dist/release.json",
  );
  await rename(join(author, "dist"), consumer);
  await rm(author, { recursive: true });

  await installAdapter(
    consumer,
    cloak,
    [host, compiler, publisher, protocol],
    ["typescript@7.0.2", "@types/node@24.19.2", "tailwindcss@4.3.5"],
  );
  for (const file of ["types.mts", "consumer.mjs"])
    await copyFile(
      join(import.meta.dirname, "../packages/host/test/packed", file),
      join(consumer, file),
    );
  const options = { cwd: consumer, stdio: "inherit" };
  // Workspace overrides do not reach npm consumers. Check their actual lockfile.
  if (process.argv.includes("--audit"))
    execFileSync("npm", ["audit", "--audit-level=moderate"], options);
  execFileSync(
    join(consumer, "node_modules/.bin/tsc"),
    [
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "false",
      "--types",
      "node",
      "types.mts",
    ],
    options,
  );
  execFileSync(process.execPath, ["--test", "consumer.mjs"], options);
} finally {
  await rm(dir, { recursive: true, force: true });
}
