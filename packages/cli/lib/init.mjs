import { randomUUID } from "node:crypto";
import { chmod, link, lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseInventory } from "@crosswindcss/protocol";
import { configFile, existing, inside, projectFile } from "./config.mjs";
import { LocalError, readJson } from "./files.mjs";
import { resolveEntries } from "./registry.mjs";
import { stylesheet } from "./stylesheet.mjs";

const relative = (root, file) => path.relative(root, file).split(path.sep).join("/");

function configuration(file, config) {
  const body = JSON.stringify(config, null, 2);
  return file.endsWith(".ts")
    ? `import type { CrosswindConfig } from "@crosswindcss/cli/config";\n\nexport default ${body} satisfies CrosswindConfig;\n`
    : `/** @satisfies {import("@crosswindcss/cli/config").CrosswindConfig} */\nexport default ${body};\n`;
}

async function project(root, framework) {
  const manifest = (await existing(path.join(root, "package.json")))
    ? await readJson(await projectFile(root, "package.json"))
    : {};
  const packages = { ...manifest.dependencies, ...manifest.devDependencies };
  const ts = !!packages.typescript || !!(await existing(path.join(root, "tsconfig.json")));
  const names = ["@crosswindcss/cli", "@crosswindcss/tailpack", "tailwindcss", "@tailwindcss/cli"];
  if (framework === "next" || packages.next) names.push("next");
  // Dependency URLs and package scripts sometimes contain credentials.
  const dependencies = names.map((name) => {
    const range = packages[name];
    const version =
      typeof range === "string" && /^[\d.^~*<=>| -]+$/.test(range)
        ? range
        : range
          ? "declared"
          : null;
    return { name, version };
  });
  return { ts, dependencies };
}

async function snapshot(root, file) {
  const directory = path.dirname(file);
  inside(root, await realpath(directory), "Installer output");
  const info = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return { file };
  if (!info.isFile()) throw new LocalError("CW_INIT_PATH", `Expected a regular file at ${file}.`);
  return { file, mode: info.mode & 0o777, bytes: await readFile(file) };
}

function append(input, line) {
  const old = input.bytes?.toString() ?? "";
  const newline = old.includes("\r\n") ? "\r\n" : "\n";
  const prefix = old && !old.endsWith("\n") ? newline : "";
  return { ...input, addition: prefix + line + newline };
}

async function replace(root, current, bytes) {
  const { file, mode } = current;
  const temp = path.join(path.dirname(file), `.crosswind-${randomUUID()}.tmp`);
  const latest = await snapshot(root, file);
  if (latest.mode !== mode || (latest.bytes && !latest.bytes.equals(current.bytes)))
    throw new LocalError(
      "CW_INIT_CHANGED",
      `${relative(root, file)} changed during review. Run init again.`,
    );
  if (!bytes) return rm(file);
  try {
    await writeFile(temp, bytes, { flag: "wx", mode });
    if (mode !== undefined) await chmod(temp, mode);
    if (current.bytes) await rename(temp, file);
    else await link(temp, file); // Another process cannot replace a newly created file.
  } finally {
    await rm(temp, { force: true });
  }
}

async function apply(root, edits, signal) {
  const completed = [];
  try {
    for (const edit of edits) {
      signal?.throwIfAborted();
      const next = Buffer.concat([edit.bytes ?? Buffer.alloc(0), Buffer.from(edit.addition)]);
      await replace(root, edit, next);
      completed.push({ edit, next });
    }
    signal?.throwIfAborted();
  } catch (error) {
    const unrestored = [];
    for (const { edit, next } of completed.reverse()) {
      try {
        const current = await snapshot(root, edit.file);
        await replace(root, { ...current, bytes: next }, edit.bytes);
      } catch {
        unrestored.push(relative(root, edit.file));
      }
    }
    if (unrestored.length)
      throw new LocalError(
        "CW_INIT_ROLLBACK",
        `Setup stopped. Check concurrent changes in ${unrestored.join(", ")}.`,
      );
    throw error;
  }
}

async function setup(root, file, options, ask, ts) {
  const choose = async (value, label, fallback) =>
    value ?? ((ask && (await ask(`${label} [${fallback}] `)).trim()) || fallback);
  const css = await choose(options.css, "Tailwind stylesheet", "src/app.css");
  const registry = await choose(
    options.registry,
    "Renderer registry",
    `src/blocks.${ts ? "ts" : "js"}`,
  );
  const fixtureLabel =
    options.cms === "wordpress"
      ? "Normalized WordPress inventory JSON"
      : "Sanitized inventory JSON";
  const fixture = await choose(options.fixture, fixtureLabel, "tests/crosswind/home.json");
  const input = async (target, flag) => {
    const resolved = await projectFile(root, target, `--${flag}`);
    return relative(root, resolved);
  };
  const config = {
    css: await input(css, "css"),
    registry: {
      path: await input(registry, "registry"),
      export: options.registryExport ?? "blocks",
    },
    content: { fixture: await input(fixture, "fixture") },
  };
  await resolveEntries(config, root);
  const inventory = await readJson(path.join(root, config.content.fixture));
  try {
    parseInventory(inventory);
  } catch {
    throw new LocalError(
      "CW_INIT_FIXTURE",
      "Choose --fixture with a normalized Crosswind inventory. Include documents, blocks, candidates and the source sequence.",
    );
  }

  const configInput = await snapshot(root, file);
  if (configInput.bytes)
    throw new LocalError("CW_INIT_CHANGED", "A config appeared during review. Run init again.");
  return [
    { ...configInput, addition: configuration(file, config) },
    ...(await connections(root, config.css)),
  ];
}

async function connections(root, css) {
  const edits = [];
  const style = await snapshot(root, await projectFile(root, css, "--css"));
  const { directory, devSource } = await stylesheet({ root, config: { css } });
  if (!devSource) {
    const dev = relative(directory, path.join(root, ".crosswind/dev.txt"));
    edits.push(append(style, `@source "${dev.startsWith("../") ? dev : "./" + dev}";`));
  }
  const ignore = await snapshot(root, path.join(root, ".gitignore"));
  if (!/^\/?\.crosswind\/?\r?$/m.test(ignore.bytes?.toString() ?? ""))
    edits.push(append(ignore, "/.crosswind/"));
  return edits;
}

export async function init(options = {}) {
  options.signal?.throwIfAborted();
  if (options.apply && options.dryRun)
    throw new LocalError("CW_INIT_FLAGS", "Choose either --dry-run or --apply.");
  const root = await realpath(options.directory ?? process.cwd());
  const { ts, dependencies } = await project(root, options.framework);
  const selected = await configFile(root, options.config);
  const file = selected ?? path.join(root, ts ? "crosswind.config.ts" : "crosswind.config.mjs");
  const result = { root, config: relative(root, file), dependencies, changes: [], applied: false };
  const configured = await existing(file);
  if (configured) {
    await projectFile(root, file, "config");
    // An existing config is executable project code. Require a named CSS path
    // before offering to restore its dev source. Never import the config here.
    if (!options.css) return result;
  } else if (selected && (await configFile(root))) {
    throw new LocalError(
      "CW_INIT_CONFIG",
      "A default Crosswind config already exists. Keep one project config.",
    );
  }
  const interactive =
    process.stdin.isTTY && !options.dryRun && !options.apply && !options.json && !options.review;
  const terminal = interactive && createInterface({ input: process.stdin, output: process.stderr });
  const ask = terminal && ((question) => terminal.question(question, { signal: options.signal }));
  try {
    if (interactive)
      for (const { name, version } of dependencies)
        console.error(`${name}  ${version ?? "missing from package.json"}`);
    const edits = configured
      ? await connections(root, options.css)
      : await setup(root, file, options, ask, ts);
    if (!edits.length) return result;
    result.changes = edits.map(({ file, addition }) => ({
      path: relative(root, file),
      before: "",
      after: addition,
    }));
    if (options.dryRun) return result;
    let approved = options.apply === true;
    if (interactive) {
      for (const change of result.changes)
        console.error(`\n${change.path}\n${change.after.trimEnd()}`);
      approved = /^y(es)?$/i.test((await ask("\nApply these changes? [y/N] ")).trim());
    } else if (options.review && !approved) {
      approved = (await options.review(structuredClone(result))) === true;
    }
    if (approved) {
      await apply(root, edits, options.signal);
      result.applied = true;
    }
    return result;
  } finally {
    if (interactive) terminal.close();
  }
}
