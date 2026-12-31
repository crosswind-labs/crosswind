import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.mjs";
import { init } from "../lib/init.mjs";
import { resolveEntries } from "../lib/registry.mjs";

const fixture = {
  version: 1,
  site: "acme",
  siteId: 1,
  sourceSequence: 7,
  contentRevision: "revision-private",
  publishing: true,
  documents: [{ id: "7", type: "page", blocks: ["acme/hero"], candidates: [] }],
};
const css = '@import "tailwindcss";\r\n/* private CSS */';

async function setup(t, ts = false) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "crosswind init ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = (name) => path.join(root, name);
  async function write(name, value) {
    await mkdir(path.dirname(file(name)), { recursive: true });
    await writeFile(file(name), typeof value === "string" ? value : JSON.stringify(value));
  }
  const read = (name) => readFile(file(name), "utf8");
  await write("package.json", {
    scripts: { dev: "next dev --port 3200", deploy: "private script" },
    dependencies: { next: "16.2.0", tailwindcss: "^4.1.0" },
    devDependencies: { "@crosswindcss/cli": "https://user:password@example.org/cli.tgz" },
  });
  await write("package-lock.json", "LOCK FILE");
  if (ts) await write("tsconfig.json", {});
  await write("src/app.css", css);
  await write(
    `src/blocks.${ts ? "ts" : "js"}`,
    `
    import { Hero } from "./hero";
    export const blocks = { "acme/hero": Hero }${ts ? " as const" : ""};
  `,
  );
  await write("src/hero.tsx", "export const Hero = () => <article />;");
  await write("tests/crosswind/home.json", fixture);
  return { directory: root, file, write, read };
}

test("dry-run returns additions without original CSS, scripts, credentials or fixture contents", async (t) => {
  const { directory, read, file } = await setup(t);
  const result = await init({
    directory,
    dryRun: true,
    json: true,
    framework: "next",
    cms: "wordpress",
  });
  assert.equal(result.applied, false);
  assert.equal(result.dependencies.find(({ name }) => name === "next").version, "16.2.0");
  assert.deepEqual(
    result.changes.map(({ path }) => path),
    ["crosswind.config.mjs", "src/app.css", ".gitignore"],
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /revision-private|private CSS|private script|password|LOCK FILE/,
  );
  assert.deepEqual(await init({ directory, json: true }), result);
  await assert.rejects(stat(file(".gitignore")), { code: "ENOENT" });
  await assert.rejects(stat(file("crosswind.config.mjs")), { code: "ENOENT" });
  assert.equal(await read("src/app.css"), css);
  await assert.rejects(init({ directory, apply: true, dryRun: true }), { code: "CW_INIT_FLAGS" });
});

for (const ts of [false, true]) {
  test(`reviewed ${ts ? "TypeScript" : "JavaScript"} setup is repeatable and preserves scripts, lockfile and CSS`, async (t) => {
    const { directory, read, write } = await setup(t, ts);
    const original = await read("package.json");
    await write(".gitignore", "dist/\n");
    const expected = await init({ directory, dryRun: true });
    const first = await init({ directory, apply: true });
    assert.equal(first.applied, true);
    assert.deepEqual(first.changes, expected.changes);
    assert.equal(first.config, `crosswind.config.${ts ? "ts" : "mjs"}`);
    const { config } = await loadConfig({ directory });
    const result = await resolveEntries(config, directory);
    assert.deepEqual(result.tailpack.entries["acme/hero"], {
      path: "src/hero.tsx",
      exports: ["Hero"],
    });
    assert.equal(await read("src/app.css"), css + '\r\n@source "../.crosswind/dev.txt";\r\n');
    assert.equal(await read(".gitignore"), "dist/\n/.crosswind/\n");
    assert.equal(await read("package.json"), original);
    assert.equal(await read("package-lock.json"), "LOCK FILE");
    const second = await init({ directory, apply: true });
    assert.deepEqual(second.changes, []);
    assert.equal(second.applied, false);
  });
}

test("declining the review leaves the project alone and existing source links are kept", async (t) => {
  const { directory, file, write } = await setup(t);
  await write("theme/main.css", css + "\r\n@source '../.crosswind/dev.txt';");
  await write(".gitignore", ".crosswind/\n");
  const result = await init({
    directory,
    css: "theme/main.css",
    review(plan) {
      assert.deepEqual(
        plan.changes.map(({ path }) => path),
        ["crosswind.config.mjs"],
      );
      return false;
    },
  });
  assert.equal(result.applied, false);
  await assert.rejects(stat(file("crosswind.config.mjs")), { code: "ENOENT" });
});

test("a named stylesheet can be repaired without running or overwriting a custom configuration", async (t) => {
  const { directory, write, read } = await setup(t);
  const custom = 'throw new Error("never import during installation");';
  await write("crosswind.config.mjs", custom);
  const options = { directory, css: "src/app.css", apply: true };
  const plan = await init(options);
  assert.deepEqual(
    plan.changes.map(({ path }) => path),
    ["src/app.css", ".gitignore"],
  );
  assert.equal(await read("crosswind.config.mjs"), custom);
  assert.deepEqual((await init(options)).changes, []);
  await assert.rejects(init({ ...options, config: "crosswind.config.ts" }), {
    code: "CW_INIT_CONFIG",
  });
});

test("cancelling review before apply leaves the named files untouched", async (t) => {
  const { directory, file, read } = await setup(t);
  const controller = new AbortController();
  await assert.rejects(
    init({
      directory,
      signal: controller.signal,
      review() {
        controller.abort();
        return true;
      },
    }),
    { name: "AbortError" },
  );
  await assert.rejects(stat(file("crosswind.config.mjs")), { code: "ENOENT" });
  assert.equal(await read("src/app.css"), css);
});

test("a failure after config and CSS writes rolls both back and preserves the concurrent edit", async (t) => {
  const { directory, file, read, write } = await setup(t);
  const original = await read("package.json");
  const initial = await readdir(directory);
  await assert.rejects(
    init({
      directory,
      async review() {
        await write(".gitignore", "other-developer-change\n");
        return true;
      },
    }),
    { code: "CW_INIT_CHANGED" },
  );
  assert.equal(await read(".gitignore"), "other-developer-change\n");
  assert.equal(await read("src/app.css"), css);
  assert.equal(await read("package.json"), original);
  await assert.rejects(stat(file("crosswind.config.mjs")), { code: "ENOENT" });
  assert.deepEqual((await readdir(directory)).sort(), [...initial, ".gitignore"].sort());
  assert.deepEqual((await readdir(file("src"))).sort(), ["app.css", "blocks.js", "hero.tsx"]);
});

test("invalid named inputs fail before any writes", async (t) => {
  const { directory, file, read, write } = await setup(t);
  await assert.rejects(
    init({ directory, apply: true, fixture: "private/missing.json" }),
    /--fixture/,
  );
  await write("tests/crosswind/home.json", { body: "secret" });
  await assert.rejects(init({ directory, apply: true }), { code: "CW_INIT_FIXTURE" });
  await write("src/blocks.js", 'export const blocks = { "hero": load() };');
  await assert.rejects(init({ directory, apply: true }), { code: "CW_REGISTRY_UNSUPPORTED" });
  await assert.rejects(stat(file("crosswind.config.mjs")), { code: "ENOENT" });
  assert.equal(await read("src/app.css"), css);
});
