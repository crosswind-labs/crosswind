import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { compile } from "tailwindcss-v4";
import { compileCandidates } from "../src/compile.mjs";
import { prepare } from "../src/managed.mjs";
import { bundleRuntime } from "../src/bundle.mjs";

const cli = join(import.meta.dirname, "../bin/crosswind-compiler.mjs");
const require = createRequire(import.meta.url);
const lock = Buffer.from("lock");
const input = {
  format: "crosswind-compiler",
  version: 1,
  site: "demo",
  release: "release",
  compiler: { tailwind: "4.3.5" },
  runtime: "exports.select = snapshot => snapshot",
  catalog: { entries: { hero: { candidates: ["p-8"] } } },
  css: '@import "tailwindcss";',
};

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), "crosswind-versions-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

test("Tailwind 3 minification preserves authored calculations and asset paths", async () => {
  const { css } = await compileCandidates({
    config: { corePlugins: { preflight: false } },
    css: '@tailwind utilities; .sample { width: calc(100% - 10px - 5px); background-image: url("https://example.org/a/../asset.svg#Logo") }',
    candidates: ["p-2", "hover:bg-blue-700"],
  });
  assert.ok(css.includes("calc(100% - 10px - 5px)"));
  assert.ok(css.includes("https://example.org/a/../asset.svg#Logo"));
  assert.ok(css.includes(".hover\\:bg-blue-700:hover"));
});

test("Tailwind 3 custom separators fail before a selected build can drop a variant", async (t) => {
  const directory = await scratch(t);
  const css = "@tailwind utilities;";
  const reference = await postcss([
    tailwindcss({
      separator: "|",
      content: [{ raw: '<div class="hover|bg-rose-300"></div>' }],
    }),
  ]).process(css, { from: undefined });
  assert.match(reference.css, /bg-rose-300:hover/);
  const invalid = { code: "UNSUPPORTED_TAILWIND_SEPARATOR", message: /"\|".*":".*hover:bg/ };
  const config = { separator: "|" };
  for (const value of [config, { presets: [config] }])
    await assert.rejects(compileCandidates({ config: value, candidates: [], css }), invalid);

  const raw = { ...input, css, compiler: { tailwind: "3.4.4" } };
  const runtime = 'exports.config = require("./theme.cjs"); exports.select = snapshot => snapshot;';
  await writeFile(join(directory, "theme.cjs"), 'module.exports = { separator: "|" };');
  await assert.rejects(bundleRuntime(runtime, join(directory, "runtime.cjs")), invalid);
  await assert.rejects(prepare({ ...raw, runtime }, lock, "test", undefined, directory), invalid);
  await assert.rejects(
    prepare({ ...raw, runtime: 'exports.config={separator:"|"}' }, lock),
    invalid,
  );
  await assert.rejects(
    prepare(
      { ...raw, runtime: 'const preset={ separator:"|" };exports.config={presets:[preset]};' },
      lock,
    ),
    invalid,
  );
  await bundleRuntime(
    'exports.config={theme:{colors:{separator:"#abc"}}};',
    join(directory, "runtime.cjs"),
  );
  await writeFile(join(directory, "input.json"), JSON.stringify({ ...raw, runtime }));
  await writeFile(join(directory, "lock"), lock);
  const result = spawnSync(
    process.execPath,
    [cli, "prepare", "--file", "input.json", "--output", "release.json", "--lockfile", "lock"],
    { cwd: directory, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).error.code, invalid.code);
  assert.match(JSON.parse(result.stderr).error.detail, invalid.message);
  await assert.rejects(readFile(join(directory, "release.json")), { code: "ENOENT" });
  const supported = await compileCandidates({
    config: { separator: ":" },
    candidates: ["hover:bg-rose-300"],
    css,
  });
  assert.match(supported.css, /bg-rose-300:hover/);
});

test("pinned v4 matches a clean Tailwind build on each add, remove and undo", async (t) => {
  const directory = await scratch(t);
  const source = join(directory, "source");
  const cssPath = join(source, "styles");
  await mkdir(cssPath, { recursive: true });
  const output = join(directory, "dist");
  const modulePath = join(source, "plugin.cjs");
  const file = (name, body) => writeFile(join(source, name), body);
  const entry = '@import "tailwindcss" prefix(tw) source(none);\n@import "./brand.css";';
  await file("styles/index.css", entry);
  await file(
    "styles/brand.css",
    '@import "../tokens.css";\n@plugin "../plugin.cjs";\n.logo{background:url("https://example.test/logo.svg")}',
  );
  await file("tokens.css", "@theme { --color-brand: #9451a1; }");
  await file(
    "plugin.cjs",
    'module.exports = ({addUtilities}) => addUtilities({".island": { margin: "17px" }});',
  );
  await file(
    "catalog.json",
    JSON.stringify({
      schema_version: 1,
      entries: {
        shell: { candidates: ["tw:flex"] },
        hero: { candidates: ["tw:hover:bg-brand", "tw:island"] },
        faq: { candidates: ["tw:w-[43px]"] },
      },
    }),
  );
  await file("select.cjs", input.runtime);
  await writeFile(join(directory, "lock"), lock);

  // Use stock Tailwind's native loaders and the original source names for the reference.
  const reference = [];
  for (const candidates of [
    ["tw:flex", "tw:w-[43px]"],
    ["tw:flex", "tw:hover:bg-brand", "tw:island"],
  ]) {
    const builder = await compile(entry, {
      base: cssPath,
      async loadStylesheet(id, base) {
        const path =
          id === "tailwindcss" ? require.resolve("tailwindcss-v4/index.css") : join(base, id);
        return { path, base: dirname(path), content: await readFile(path, "utf8") };
      },
      async loadModule() {
        return { path: modulePath, base: source, module: require(modulePath) };
      },
    });
    reference.push(builder.build(candidates.sort()));
  }
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: directory });
  run(
    "artifact",
    "--css",
    "source/styles/index.css",
    "--catalog",
    "source/catalog.json",
    "--runtime",
    "source/select.cjs",
    "--tailwind",
    "4.3.5",
    "--site",
    "demo",
    "--release",
    "demo-v4",
    "--output",
    "dist/artifact.json",
    "--style-inputs",
    "blocks-and-candidates-v1",
  );
  await rm(source, { recursive: true });
  run(
    "prepare",
    "--file",
    "dist/artifact.json",
    "--lockfile",
    "lock",
    "--output",
    "dist/release.json",
  );
  const release = JSON.parse(await readFile(join(output, "release.json"), "utf8"));
  assert.deepEqual(release.compiler, { tailwind: "4.3.5", node: 24 });
  assert.equal(release.styleInputs, "blocks-and-candidates-v1");
  assert.ok(!release.executable.includes(source));
  await writeFile(join(output, "compiled.cjs"), release.executable);
  const portable = require(join(output, "compiled.cjs"));
  const builds = [];
  for (const selected of ["faq", "hero", "faq", "hero"]) {
    const { css, metadata } = await portable.compile({ entries: ["shell", selected] });
    assert.equal(css, reference[selected === "hero" ? 1 : 0]);
    assert.match(css, /box-sizing: border-box/);
    assert.match(css, /https:\/\/example.test\/logo\.svg/);
    assert.equal(css.includes("margin: 17px"), selected === "hero");
    assert.equal(css.includes("bg-brand:hover"), selected === "hero");
    assert.equal(css.includes("width: 43px"), selected === "faq");
    assert.deepEqual(metadata.selectedEntries, [selected, "shell"]);
    builds.push(css);
  }
  assert.equal(builds[0], builds[2]);
  assert.equal(builds[1], builds[3]);
  await assert.rejects(
    portable.compile({ entries: ["shell"], candidates: ["tw:bg-[url(./relative.svg)]"] }),
    { code: "RELATIVE_TAILWIND_ASSET" },
  );
});

test("direct JS v4 compilation resolves built-in imports and refuses unsupported inputs early", async (t) => {
  const directory = await scratch(t);
  const options = {
    css: '@import "tailwindcss/theme.css"; @tailwind utilities;',
    candidates: ["text-teal-500"],
    tailwindVersion: "4.3.5",
  };
  assert.match((await compileCandidates(options)).css, /--color-teal-500/);
  await assert.rejects(compileCandidates({ ...options, config: { prefix: "tw" } }), {
    code: "UNSUPPORTED_TAILWIND_CONFIG",
  });
  await assert.rejects(prepare({ ...input, compiler: { tailwind: "3.4.4" } }, lock), {
    code: "TAILWIND_VERSION_MISMATCH",
  });
  await assert.rejects(prepare({ ...input, runtime: 'exports.config = { prefix: "tw" };' }, lock), {
    code: "UNSUPPORTED_TAILWIND_CONFIG",
  });
  await writeFile(join(directory, "loop.css"), '@import "./loop.css";');
  for (const [css, code] of [
    ['@import "./loop.css";', "CIRCULAR_TAILWIND_IMPORT"],
    ['@import "tailwindcss"; @source "./components";', "UNSUPPORTED_TAILWIND_SOURCE"],
    ['@import "tailwindcss" source("./project");', "UNSUPPORTED_TAILWIND_SOURCE"],
    ['@import "tailwindcss"; @config "./legacy.cjs";', "UNSUPPORTED_TAILWIND_CONFIG"],
    ['@import "./missing.css";', "UNRESOLVED_TAILWIND_IMPORT"],
    ['@import "tailwindcss"; .logo { background: url(./private.svg); }', "RELATIVE_TAILWIND_ASSET"],
    ['@import "tailwindcss/theme.css";', "MISSING_TAILWIND_UTILITIES"],
    ['@reference "tailwindcss";', "MISSING_TAILWIND_UTILITIES"],
    ['@import "tailwindcss"; .bad { @apply no-such-utility; }', "INVALID_TAILWIND_CSS"],
  ]) {
    await assert.rejects(prepare({ ...input, css }, lock, "test", undefined, directory), { code });
  }
});

test("an isolated v3 library loads a site selector and stylesheet without source rewriting", async (t) => {
  const { bundleStyleLibrary } = await import("../src/managed.mjs");
  const dir = await scratch(t);
  const assets = join(dir, "assets/crosswind");
  await mkdir(assets, { recursive: true });
  const entry = join(dir, "runtime.cjs");
  await writeFile(entry, await bundleStyleLibrary());
  await writeFile(join(assets, "site.css"), "@tailwind utilities;");
  await writeFile(join(assets, "selector.cjs"),
    "exports.select = ({ tokens }) => ({ entries: [], candidates: tokens })");
  const lib = createRequire(import.meta.url)(entry);
  assert.match((await lib.compile({ tokens: ["grid"] })).css, /display:grid/);
  assert.doesNotMatch((await lib.compile({ tokens: ["flex"] })).css, /display:grid/);
});

test("v4 checks URLs generated by selected utilities as well as authored CSS", async () => {
  const candidates = ["bg-[url(./relative.svg)]"];
  const options = { css: input.css, tailwindVersion: input.compiler.tailwind, candidates };
  const invalid = { code: "RELATIVE_TAILWIND_ASSET" };
  await assert.rejects(compileCandidates(options), invalid);
  await assert.rejects(
    prepare({ ...input, catalog: { entries: { hero: { candidates } } } }, lock),
    invalid,
  );
  const { css } = await compileCandidates({
    ...options,
    candidates: ["bg-[url(https://static.example/logo.svg)]"],
  });
  assert.match(css, /background-image: url\(https:\/\/static.example\/logo\.svg\)/);
});
