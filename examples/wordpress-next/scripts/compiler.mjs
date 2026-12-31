import { execFileSync } from "node:child_process";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { prepare } from "@crosswindcss/compiler/managed";
import { resolveEntries } from "@crosswindcss/cli";
import { ThreadCompiler } from "@crosswindcss/host";

const read = (file) => readFile(file, "utf8");
const json = async (file) => JSON.parse(await read(file));
const digest = (input) => createHash("sha256").update(input).digest("hex");

export async function compileRelease({ legacy = false, site = "notes" } = {}) {
  await mkdir(".crosswind", { recursive: true });
  const { tailpack, entries: registry } = await resolveEntries({
    registry: { path: "components/registry.mjs" },
    always: { shell: { path: "components/Shell.jsx", exports: ["Shell"] } },
    css: "input.css",
    content: { fixture: "fixtures/inventory.json" },
  }, process.cwd());
  // The generated file lives one directory below the source tree.
  await writeFile(".crosswind/tailpack.json", JSON.stringify({ ...tailpack, root: ".." }));
  execFileSync(
    process.execPath,
    [
      ".packages/scanner/node_modules/@crosswindcss/tailpack/bin/tailpack.mjs",
      "build",
      "--strict",
      "--config",
      ".crosswind/tailpack.json",
      "--output",
      ".crosswind/catalog.json",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const { schema_version, entries } = await json(".crosswind/catalog.json");
  // Keep compiler input independent of checkout paths and scanner diagnostics.
  const catalog = {
    schema_version,
    entries: Object.fromEntries(
      Object.entries(entries).map(([name, { candidates }]) => [name, { candidates }]),
    ),
  };
  if (legacy) delete registry["field/aside"];
  const runtime = `module.exports = require("./runtime.cjs")(${JSON.stringify(registry)});`;
  const inputs = {
    site,
    version: 1,
    format: "crosswind-compiler",
    styleInputs: "blocks-and-candidates-v1",
    compiler: { tailwind: "3.4.4" },
    css: await read("input.css"),
    catalog,
    runtime,
  };
  const lock = await read("package-lock.json");
  const release = digest(
    JSON.stringify([
      inputs,
      lock,
      await read("theme.cjs"),
      await read("runtime.cjs"),
      await read("components/Blocks.jsx"),
      await read("components/Shell.jsx"),
    ]),
  ).slice(0, 24);
  const result = await prepare({ ...inputs, release }, Buffer.from(lock), "field-notes");
  await writeFile(`.crosswind/${release}.json`, JSON.stringify(result));
  return result;
}

if (import.meta.main) {
  const artifact = await compileRelease({ site: process.env.CROSSWIND_SITE });
  if (process.argv[2] === "fixture") {
    const inventory = await json(process.argv[3] || "fixtures/inventory.json");
    const { css, metadata } = await new ThreadCompiler().compile(artifact, inventory);
    await writeFile(".crosswind/fixture.css", css);
    console.log({ ...metadata, hash: digest(css), file: ".crosswind/fixture.css" });
  } else console.log(artifact.release);
}
