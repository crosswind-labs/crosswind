import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defineConfig, loadConfig, projectFile } from "../lib/config.mjs";
import { resolveEntries } from "../lib/registry.mjs";

const basic = {
  css: "src/app.css",
  content: { fixture: "home.json" },
  registry: { path: "src/blocks.ts" },
};

async function project(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "crosswind config ")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, "project");
  async function write(name, source) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof source === "string" ? source : JSON.stringify(source));
  }
  await write("package.json", { type: "commonjs" });
  await write("src/app.css", '@import "tailwindcss";');
  await write("home.json", {});
  await write("src/components/index.ts", 'throw new Error("must not import application code");');
  await write("src/shell.tsx", "export function Shell() { return null }");
  return { root, write };
}

test("config imports project helpers and registry reading never imports the app", async (t) => {
  const { root, write } = await project(t);
  await write("paths.mjs", 'export const registry = "src/blocks.ts";');
  await write(
    "crosswind.config.ts",
    `
    import { registry } from "./paths.mjs";
    const css: string = "src/app.css";
    export default {
      css, registry: { path: registry, export: "renderers" },
      always: { shell: { path: "src/shell.tsx", exports: ["Shell"] } },
      content: { read: async ({signal}) => ({ aborted: signal.aborted }), ignore: ["metadata"] },
      sources: ["src", "templates/**/*.vue"],
      preview: { command: ["npm", "start"] },
      select: async snapshot => ({ entries: ["shell"], handled: snapshot.blocks }),
    } as const;
  `,
  );
  await write(
    "src/blocks.ts",
    `
    import type { Renderer } from "not-installed";
    import { Hero as Banner, FAQ } from "./components";
    throw new Error("Do not execute this registry");
    const blocks = { "acme/hero": Banner, FAQ } as const satisfies Record<string, Renderer>;
    export { blocks as renderers };
  `,
  );
  const result = await loadConfig({ directory: root });
  assert.equal(result.root, root);
  assert.equal(result.file, path.join(root, "crosswind.config.ts"));
  assert.deepEqual(await result.config.select({ blocks: ["hero"] }), {
    entries: ["shell"],
    handled: ["hero"],
  });
  assert.deepEqual(await result.config.content.read({ signal: AbortSignal.abort() }), {
    aborted: true,
  });
  const mapping = await resolveEntries(result.config, root);
  assert.deepEqual(mapping.entries, { "acme/hero": "acme/hero", FAQ: "FAQ" });
  assert.deepEqual(mapping.baseEntries, ["shell"]);
  assert.equal(mapping.mappingFile, "src/blocks.ts");
  assert.deepEqual(mapping.tailpack, {
    version: 1,
    root: ".",
    entries: {
      shell: { path: "src/shell.tsx", exports: ["Shell"] },
      "acme/hero": { path: "src/components/index.ts", exports: ["Hero"] },
      FAQ: { path: "src/components/index.ts", exports: ["FAQ"] },
    },
  });
});

test("project paths, config formats and nested options fail with actionable input names", async (t) => {
  const { root, write } = await project(t);
  await write("crosswind.config.ts", "export default {}");
  await write("crosswind.config.mjs", `export default ${JSON.stringify(basic)};`);
  await assert.rejects(loadConfig({ directory: root }), /both crosswind.config/);
  assert.deepEqual(
    (await loadConfig({ directory: root, config: "crosswind.config.mjs" })).config,
    basic,
  );
  await assert.rejects(loadConfig({ directory: root, config: "bad.js" }), /Choose a .ts or .mjs/);
  await write("../outside.json", {});
  await assert.rejects(projectFile(root, "../outside.json"), /inside the project/);
  if (process.platform !== "win32") {
    await symlink("../outside.json", path.join(root, "escape.json"));
    await assert.rejects(projectFile(root, "escape.json"), /inside the project/);
    await symlink("..", path.join(root, "linked"));
    const escaped = { ...basic, sources: ["linked/**/*.html"] };
    await write("escape.mjs", `export default ${JSON.stringify(escaped)};`);
    await assert.rejects(
      loadConfig({ directory: root, config: "escape.mjs" }),
      /sources must stay inside/,
    );
  }
  for (const [overrides, message] of [
    [{ typo: true }, /typo/],
    [{ sources: "src" }, /sources/],
    [{ required: ["p-4 flex"] }, /required/],
    [{ select: {} }, /select/],
    [{ preview: { command: "npm run preview" } }, /preview.command/],
    [{ content: { read: true } }, /content.read/],
    [{ content: { fixture: "home.json", intervalMs: -1 } }, /intervalMs/],
    [{ content: { fixture: "home.json", token: "secret" } }, /content.token/],
    [{ content: {} }, /content.fixture/],
    [{ entries: {} }, /registry or explicit entries/],
    [{ catalog: "catalog.json" }, /With catalog/],
    [
      { registry: undefined, entries: { hero: { path: "a", export: "Hero" } } },
      /entries.hero.export/,
    ],
    [{ registry: undefined, catalog: "tailpack.json", entries: { hero: [] } }, /entries.hero/],
  ]) {
    assert.throws(() => defineConfig({ ...basic, ...overrides }), message);
  }
});

test("unsupported registry syntax names the source and offers an explicit mapping", async (t) => {
  const { root, write } = await project(t);
  for (const object of [
    "{ ...other, hero: Hero }",
    "{ [key]: Hero }",
    "{ hero: () => Hero }",
    "{ hero: conditional ? Hero : FAQ }",
    "{ hero: Hero, hero: FAQ }",
    "{ get hero() { return Hero; } }",
    "{ hero: UI.Hero }",
    "{ hero: Default }",
    "{ hero: missing }",
    "makeBlocks(Hero)",
    "{}",
    "{",
  ]) {
    await write(
      "src/blocks.ts",
      `
      import Default, { Hero, FAQ } from "./components";
      import * as UI from "./components";
      export const blocks = ${object};
    `,
    );
    await assert.rejects(resolveEntries(basic, root), {
      code: "CW_REGISTRY_UNSUPPORTED",
      message: /src\/blocks.ts.*explicit entries/,
    });
  }
  for (const source of ["./missing", "@ui/widgets"]) {
    await write(
      "src/blocks.ts",
      `import { Hero } from "${source}"; export const blocks = { Hero };`,
    );
    await assert.rejects(resolveEntries(basic, root), /explicit entries/);
  }
  for (const expression of [
    "Object.assign(blocks, extra)",
    "blocks.Hero = make()",
    "delete blocks.Hero",
  ]) {
    await write(
      "src/blocks.ts",
      `import { Hero } from "./components"; export const blocks = { Hero }; ${expression};`,
    );
    await assert.rejects(resolveEntries(basic, root), /after declaration.*explicit entries/);
  }
  await write(
    "src/blocks.ts",
    `import { Hero } from "./components"; export const blocks = { Hero };`,
  );
  await write("src/components.ts", "export const Hero = 1;");
  await assert.rejects(resolveEntries(basic, root), /Ambiguous import/);
});

test("TypeScript registries can use emitted JS specifiers and a default export", async (t) => {
  const { root, write } = await project(t);
  await write(
    "src/blocks.ts",
    `
    import { Hero } from "./components/index.js";
    export default { hero: Hero };
  `,
  );
  const result = await resolveEntries(
    { ...basic, registry: { ...basic.registry, export: "default" } },
    root,
  );
  assert.deepEqual(result.tailpack.entries.hero, {
    path: "src/components/index.ts",
    exports: ["Hero"],
  });
});

test("explicit entries keep template sources, variants and shared styling separate", async (t) => {
  const { root, write } = await project(t);
  await write("src/View.vue", "<Button />");
  const entries = {
    hero: { path: "src/View.vue", candidates: ["bg-orange-600"], sources: ["src/Button.vue"] },
  };
  const config = {
    css: basic.css,
    content: basic.content,
    entries,
    resolve: { external: ["react"], external_exports: { kit: ["Icon"] } },
  };
  await write("local.mjs", `export default ${JSON.stringify(config)};`);
  const loaded = await loadConfig({ directory: root, config: "local.mjs" });
  const mapped = await resolveEntries(loaded.config, root);
  assert.equal(mapped.mappingFile, "local.mjs");
  assert.deepEqual(mapped.tailpack.entries, entries);
  assert.deepEqual(mapped.tailpack.resolve, config.resolve);
  await assert.rejects(resolveEntries({ ...config, always: entries }, root), /Shared entry/);
  await assert.rejects(
    resolveEntries({ ...config, resolve: { alias: {} } }, root),
    /resolve.alias/,
  );
  await assert.rejects(
    resolveEntries({ ...config, resolve: { aliases: { ui: "../" } } }, root),
    /inside the project/,
  );
});

test("existing Tailpack config rebases its root and validates named mappings", async (t) => {
  const { root, write } = await project(t);
  const tailpack = {
    version: 1,
    root: "../..",
    entries: {
      shell: { path: "src/shell.tsx" },
      hero: { path: "src/components/index.ts", exports: ["Hero"] },
    },
    candidates: ["sr-only"],
    resolve: { aliases: { "@ui": "src" } },
  };
  const config = {
    css: basic.css,
    content: basic.content,
    catalog: "apps/site/tailpack.json",
    baseEntries: ["shell"],
    entries: { "acme/hero": ["hero", "shell"] },
  };
  await write(config.catalog, tailpack);
  const mapping = await resolveEntries(config, root);
  assert.deepEqual(mapping.tailpack, { ...tailpack, root: "." });
  assert.deepEqual(mapping.entries, config.entries);
  assert.deepEqual(mapping.baseEntries, ["shell"]);
  await assert.rejects(
    resolveEntries({ ...config, baseEntries: ["typo"] }, root),
    /Unknown entry "typo"/,
  );
  await write(config.catalog, { ...tailpack, root: "../../.." });
  await assert.rejects(resolveEntries(config, root), /inside the project/);
  await write(config.catalog, { ...tailpack, version: 2 });
  await assert.rejects(resolveEntries(config, root), /version 1/);
});
