import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Platform, ThreadCompiler, TrustedNodeCompiler, validatePackage } from "../src/index.mjs";

const compiler = new TrustedNodeCompiler({ trusted: true });
const snapshot = {
  version: 1,
  site: "demo",
  siteId: 1,
  publishing: true,
  contentRevision: "one",
  documents: [],
};
const input = {
  format: "crosswind-compiler",
  version: 1,
  site: "demo",
  release: "old",
  compiler: { tailwind: "3.4.4" },
  css: "@tailwind utilities;",
  runtime: 'exports.select=async () => ({entries:["shell"]})',
  catalog: { entries: { shell: { candidates: ["flex"] } } },
};
const prepared = {
  format: "crosswind-managed-release",
  version: 1,
  site: "demo",
  release: "old",
  architecture: "portable",
  compiler: { tailwind: "3.4.4", node: 24 },
  provenance: { lockfileSha256: "a".repeat(64) },
  executable: 'exports.compile = async () => "a{}";',
};

test("raw v1 inputs can omit analytics and use a legacy runtime directory", async (t) => {
  const resolveDir = await mkdtemp(join(tmpdir(), "crosswind-runtime-"));
  t.after(() => rm(resolveDir, { recursive: true, force: true }));
  await writeFile(join(resolveDir, "entries.json"), '["shell"]');
  const adapter = new TrustedNodeCompiler({ trusted: true, resolveDir });
  const result = await adapter.compile(
    {
      ...input,
      runtime: 'exports.select=async () => ({entries:require("./entries.json")})',
    },
    snapshot,
  );
  assert.match(result.css, /display:flex/);
  assert.deepEqual(result.metadata.selectedEntries, ["shell"]);
  assert.equal("baselineBytes" in result.metadata, false);
  for (const entry of ["absent", "constructor"]) {
    await assert.rejects(
      adapter.compile(
        {
          ...input,
          runtime: `exports.select=async () => ({entries:["${entry}"]})`,
        },
        snapshot,
      ),
      /unknown catalog entry/,
    );
  }
});

test("legacy prepared executables can return CSS or timing without analytics", async () => {
  assert.deepEqual(await compiler.compile(prepared, snapshot), { css: "a{}", metadata: {} });
  const result = await new ThreadCompiler().compile(
    {
      ...prepared,
      assets: { "assets/nested/page.css": Buffer.from("b{}").toString("base64") },
      executable: `exports.compile = () => ({
      css: require("node:fs").readFileSync(__dirname + "/assets/nested/page.css", "utf8"),
      buildMs: 0
    });`,
    },
    snapshot,
  );
  assert.deepEqual(result, { css: "b{}", metadata: { buildMs: 0 } });
});

test("version, site and entry point mismatches never fall back to the other format", async () => {
  let puts = 0;
  const platform = Platform.make({
    repository: { environment: async () => ({ project: "demo" }) },
    artifacts: {
      put: async () => {
        puts++;
      },
    },
  });
  for (const artifact of [
    { ...prepared, version: 2 },
    { ...input, format: "crosswind-managed-release" },
    { ...input, compiler: { tailwind: "4.0.0" } },
    { ...prepared, assets: { "assets/../bad": "" } },
  ]) {
    assert.throws(() => validatePackage(artifact), /Invalid/);
    await assert.rejects(platform.registerRelease("agency", "demo", artifact, []), /Invalid/);
  }
  assert.equal(puts, 0);
  await assert.rejects(
    compiler.compile(prepared, { ...snapshot, site: "other" }),
    /different site/,
  );
  await assert.rejects(
    compiler.compile({ ...input, runtime: prepared.executable }, snapshot),
    /export select/,
  );
  await assert.rejects(
    compiler.compile({ ...prepared, executable: input.runtime }, snapshot),
    /export compile/,
  );
  await assert.rejects(
    compiler.compile(
      {
        ...prepared,
        executable: 'exports.compile = () => require("tailwindcss");',
      },
      snapshot,
    ),
    /unbundled dependency/,
  );
});

test("aborting a prepared worker removes its private files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-cancel-"));
  const marker = join(dir, "started");
  const controller = new AbortController();
  t.after(() => {
    controller.abort();
    return rm(dir, { recursive: true, force: true });
  });
  const pending = new ThreadCompiler().compile(
    {
      ...prepared,
      assets: { "assets/file": "Zg==" },
      executable: `exports.compile = () => {
      require("node:fs").writeFileSync(${JSON.stringify(marker)}, __dirname);
      return new Promise(() => setInterval(() => {}, 1000));
    };`,
    },
    snapshot,
    { signal: controller.signal },
  );
  const rejected = assert.rejects(pending, /stopped/);
  let folder;
  for (let attempt = 0; !folder && attempt < 200; ++attempt) {
    await delay(20);
    folder = await readFile(marker, "utf8").catch(() => "");
  }
  assert.ok(folder);
  assert.equal(await readFile(join(folder, "assets/file"), "utf8"), "f");
  controller.abort(new Error("stopped"));
  await rejected;
  await assert.rejects(stat(folder), { code: "ENOENT" });
});
