import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare } from "../src/managed.mjs";
import { inlinePreflight } from "../src/preflight.mjs";
import { bundleRuntime } from "../src/bundle.mjs";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const cli = join(import.meta.dirname, "../bin/crosswind-compiler.mjs");

async function runPortable(release) {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-standalone-"));
  try {
    const file = join(dir, "release.cjs");
    await writeFile(file, release.executable);
    const { default: runtime } = await import(pathToFileURL(file));
    return await runtime.compile({ documents: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("portable managed packaging works from an explicit artifact without workspace scripts or source analysis", async () => {
  const artifact = {
    version: 1,
    format: "crosswind-compiler",
    site: "test",
    release: "release",
    runtime:
      'exports.config={corePlugins:{preflight:false}};exports.select=()=>({entries:["shell"],candidates:[]});',
    catalog: { entries: { shell: { candidates: ["p-8"], sources: ["private/shell.tsx"] } } },
    baselineBytes: 0,
    css: "@tailwind utilities;",
    compiler: { tailwind: "3.4.4" },
  };
  const result = await prepare(artifact, Buffer.from("lockfile"), "test");
  assert.equal(result.format, "crosswind-managed-release");
  assert.doesNotMatch(result.executable, /private\/shell\.tsx/);
  const { css, metadata } = await runPortable(result);
  assert.match(css, /padding:2rem/);
  assert.equal(metadata.baselineBytes, 0);
  assert.equal("baselineGzipBytes" in metadata, false);
});
test("artifact command joins explicit inputs and prepares a working release", async () => {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-artifact-"));
  try {
    await writeFile(
      join(dir, "catalog.json"),
      JSON.stringify({ entries: { shell: { candidates: ["p-8"] } } }),
    );
    await writeFile(
      join(dir, "runtime.cjs"),
      'exports.config={corePlugins:{preflight:false}};exports.select=()=>({entries:["shell"],candidates:[]})',
    );
    await writeFile(join(dir, "input.css"), "@tailwind utilities;");
    await writeFile(join(dir, "lock"), "lockfile");
    execFileSync(
      process.execPath,
      [
        cli,
        "artifact",
        "--catalog",
        "catalog.json",
        "--runtime",
        "runtime.cjs",
        "--css",
        "input.css",
        "--site",
        "test",
        "--release",
        "v1",
        "--output",
        "artifact.json",
      ],
      { cwd: dir },
    );
    execFileSync(
      process.execPath,
      [cli, "prepare", "--file", "artifact.json", "--lockfile", "lock", "--output", "release.json"],
      { cwd: dir },
    );
    const release = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    assert.equal(release.release, "v1");
    const result = await runPortable(release);
    assert.match(result.css, /padding:2rem/);
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [
          cli,
          "artifact",
          "--catalog",
          "catalog.json",
          "--runtime",
          "runtime.cjs",
          "--css",
          "input.css",
          "--site",
          "../bad",
          "--release",
          "v1",
          "--output",
          "other.json",
        ],
        { cwd: dir, stdio: "ignore" },
      ),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("preflight packaging fails closed if Tailwind changes the file read", () => {
  const read = '_fs.default.readFileSync(_path.join(__dirname, "./css/preflight.css"), "utf8")';
  assert.equal(inlinePreflight(read, "$&"), '"$&"');
  for (const source of ["changed", read + read])
    assert.throws(() => inlinePreflight(source, "css"), /TAILWIND_PREFLIGHT_PACKAGING_CHANGED/);
});

test("the runtime bundle rejects dynamic imports and reports missing imports at the source", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-source-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "runtime"));
  const file = join(dir, "runtime/index.cjs");
  await writeFile(file, 'exports.config = require("./missing-config.cjs")');
  await writeFile(join(dir, "catalog.json"), '{"entries":{}}');
  await writeFile(join(dir, "input.css"), "@tailwind utilities;");
  const result = spawnSync(
    process.execPath,
    [
      cli,
      "artifact",
      "--site",
      "demo",
      "--release",
      "r1",
      "--catalog",
      "catalog.json",
      "--runtime",
      file,
      "--css",
      "input.css",
      "--output",
      "dist/compiler.json",
    ],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const { error } = JSON.parse(result.stderr);
  assert.equal(error.code, "UNRESOLVED_RUNTIME_IMPORT");
  assert.match(error.detail, /missing-config\.cjs/);
  assert.ok(error.detail.endsWith(join(dir, "runtime")));
  for (const expression of ["require(file)", "import(file)"])
    await assert.rejects(
      bundleRuntime(`exports.config=${expression}`, file),
      /DYNAMIC_RUNTIME_IMPORT/,
    );
});

test("legacy authoring input uses an explicit resolution directory and rejects unsupported versions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const raw = {
    version: 1,
    format: "crosswind-compiler",
    site: "demo",
    release: "legacy",
    runtime: 'exports.config=require("./config.cjs");exports.select=()=>({entries:["page"]});',
    compiler: { tailwind: "3.4.4" },
    css: "@tailwind utilities;",
    catalog: { entries: { page: { candidates: ["p-page"] } } },
  };
  await writeFile(join(dir, "config.cjs"), 'module.exports={theme:{spacing:{page:"61px"}}}');
  await mkdir(join(dir, "dist"));
  await writeFile(join(dir, "dist/compiler.json"), JSON.stringify(raw));
  await writeFile(join(dir, "lock"), "lock");
  await assert.rejects(
    prepare({ ...raw, version: 2 }, Buffer.from("lock")),
    /UNSUPPORTED_COMPILER_ARTIFACT/,
  );
  await assert.rejects(
    prepare({ ...raw, compiler: { tailwind: "4.0.0" } }, Buffer.from("lock")),
    /UNSUPPORTED_COMPILER_ARTIFACT/,
  );
  execFileSync(
    process.execPath,
    [
      cli,
      "prepare",
      "--file",
      "dist/compiler.json",
      "--resolve-dir",
      ".",
      "--lockfile",
      "lock",
      "--output",
      "prepared/release.json",
    ],
    { cwd: dir },
  );
  const release = JSON.parse(await readFile(join(dir, "prepared/release.json"), "utf8"));
  await rm(join(dir, "config.cjs"));
  assert.equal(release.provenance.source, "public-compiler");
  assert.match((await runPortable(release)).css, /padding:61px/);
  await assert.rejects(prepare(release, Buffer.from("lock")), /UNSUPPORTED_COMPILER_ARTIFACT/);
});
