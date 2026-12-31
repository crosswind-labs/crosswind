import { realpath, stat } from "node:fs/promises";
import * as modules from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LocalError } from "./files.mjs";

const filenames = new WeakMap();

export function mappingPath(config) {
  return filenames.get(config) ?? "crosswind.config";
}

export function invalid(message, cause) {
  const error = new LocalError("CW_CONFIG_INVALID", message);
  if (cause) error.cause = cause;
  throw error;
}

export function record(value, label, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    invalid(`${label} must be an object.`);
  for (const key of Object.keys(value)) {
    if (keys && !keys.includes(key)) invalid(`Unknown option ${label}.${key}.`);
    text(key, `${label} key`);
  }
  return value;
}

export function text(value, label) {
  if (typeof value !== "string" || !value.trim() || /[\0\r\n]/.test(value))
    invalid(`${label} must be a nonempty string.`);
  return value;
}

export function strings(value, label, required = false) {
  if (!Array.isArray(value) || (required && !value.length))
    invalid(`${label} must be ${required ? "a nonempty" : "an"} array of strings.`);
  for (const item of value) text(item, label);
}

export function inside(root, file, label) {
  const relative = path.relative(root, file);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    invalid(`${label} must stay inside the project directory.`);
  return file;
}

export async function projectFile(root, value, label = "File") {
  const candidate = inside(root, path.resolve(root, text(value, label)), label);
  const file = await realpath(candidate).catch((cause) =>
    invalid(`Cannot read ${label} at ${value}. Check the project directory and file path.`, cause),
  );
  inside(await realpath(root), file, label);
  if (!(await stat(file)).isFile()) invalid(`${label} must name a regular file. Got ${value}.`);
  return file;
}

// Check the named prefix of a glob before the scanner starts. The scanner
// decides which files match, including a missing file created later in dev.
export async function projectPattern(root, directory, value, label) {
  const target = inside(root, path.resolve(directory, value), label);
  const parts = path.relative(root, target).split(path.sep);
  const wildcard = parts.findIndex((part) => /[*?{[]/.test(part));
  let prefix = wildcard < 0 ? target : path.join(root, ...parts.slice(0, wildcard));
  while (prefix !== root) {
    try {
      inside(root, await realpath(prefix), label);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      prefix = path.dirname(prefix);
    }
  }
}

export async function existing(file) {
  try {
    return await stat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function configFile(root, name) {
  if (name !== undefined) {
    if (!/\.(mjs|ts)$/.test(text(name, "config")))
      invalid("Choose a .ts or .mjs Crosswind config.");
    return inside(root, path.resolve(root, name), "config");
  }
  const ts = path.join(root, "crosswind.config.ts");
  const js = path.join(root, "crosswind.config.mjs");
  if (await existing(ts)) {
    if (await existing(js))
      invalid(
        "Found both crosswind.config.ts and crosswind.config.mjs. Keep one or choose --config.",
      );
    return ts;
  }
  if (await existing(js)) return js;
}

function tokens(value, label) {
  strings(value, label);
  if (value.some((candidate) => /\s/.test(candidate)))
    invalid(`${label} must contain complete class names without whitespace.`);
}

function declarations(entries, label) {
  for (const [name, entry] of Object.entries(record(entries, label))) {
    const key = `${label}.${name}`;
    record(entry, key, ["path", "exports", "sources", "candidates"]);
    text(entry.path, `${key}.path`);
    if (entry.exports !== undefined) strings(entry.exports, `${key}.exports`, true);
    if (entry.sources !== undefined) strings(entry.sources, `${key}.sources`);
    if (entry.candidates !== undefined) tokens(entry.candidates, `${key}.candidates`);
  }
}

export function validateTailpack(tailpack) {
  record(tailpack, "Tailpack", ["version", "root", "entries", "candidates", "resolve"]);
  if (tailpack.version !== undefined && tailpack.version !== 1)
    invalid("Use a version 1 Tailpack config.");
  if (tailpack.root !== undefined) text(tailpack.root, "Tailpack root");
  if (tailpack.candidates !== undefined) tokens(tailpack.candidates, "Tailpack candidates");
  declarations(tailpack.entries, "entries");
  if (!Object.keys(tailpack.entries).length) invalid("Configure at least one Tailpack entry.");
  const resolver = tailpack.resolve;
  if (resolver === undefined) return;
  record(resolver, "resolve", [
    "aliases",
    "tsconfig",
    "external",
    "external_exports",
    "conditions",
    "extensions",
    "overrides",
  ]);
  for (const key of ["external", "conditions", "extensions"])
    if (resolver[key] !== undefined) strings(resolver[key], `resolve.${key}`);
  for (const key of ["aliases", "external_exports"]) {
    if (resolver[key] === undefined) continue;
    const validate = key === "aliases" ? text : strings;
    for (const [name, value] of Object.entries(record(resolver[key], `resolve.${key}`)))
      validate(value, `resolve.${key}.${name}`);
  }
  if (resolver.tsconfig != null) text(resolver.tsconfig, "resolve.tsconfig");
  if (resolver.overrides === undefined) return;
  if (!Array.isArray(resolver.overrides)) invalid("resolve.overrides must be an array.");
  for (const item of resolver.overrides) {
    record(item, "resolve.overrides", ["from", "to", "imported_from", "exclude_importers"]);
    text(item.from, "resolve.overrides.from");
    text(item.to, "resolve.overrides.to");
    if (item.imported_from != null) text(item.imported_from, "resolve.overrides.imported_from");
    if (item.exclude_importers !== undefined)
      strings(item.exclude_importers, "resolve.overrides.exclude_importers");
  }
}

export function defineConfig(config) {
  record(config, "config", [
    "css",
    "content",
    "select",
    "sources",
    "required",
    "preview",
    "catalog",
    "baseEntries",
    "entries",
    "registry",
    "always",
    "resolve",
  ]);
  text(config.css, "css");
  const content = record(config.content, "content", ["fixture", "read", "ignore", "intervalMs"]);
  if (content.read === undefined && content.fixture === undefined)
    invalid("Choose content.fixture for offline input or provide content.read().");
  if (content.fixture !== undefined) text(content.fixture, "content.fixture");
  if (content.read !== undefined && typeof content.read !== "function")
    invalid("content.read must be a function.");
  if (content.ignore !== undefined) strings(content.ignore, "content.ignore");
  if (
    content.intervalMs !== undefined &&
    (!Number.isInteger(content.intervalMs) ||
      content.intervalMs < 1 ||
      content.intervalMs > 2_147_483_647)
  )
    invalid("content.intervalMs must be a positive integer within the Node timer range.");
  if (config.select !== undefined && typeof config.select !== "function")
    invalid("select must be a function.");
  if (config.sources !== undefined) strings(config.sources, "sources", true);
  if (config.required !== undefined) tokens(config.required, "required");
  if (config.preview !== undefined) {
    record(config.preview, "preview", ["command"]);
    strings(config.preview.command, "preview.command", true);
  }
  if (config.catalog !== undefined) {
    text(config.catalog, "catalog");
    if (
      config.registry !== undefined ||
      config.always !== undefined ||
      config.resolve !== undefined
    )
      invalid(
        "With catalog, use entries and baseEntries. Keep resolver settings in the Tailpack file.",
      );
    if (config.baseEntries !== undefined) strings(config.baseEntries, "baseEntries");
    if (config.entries === undefined && !config.select)
      invalid("Provide entries mapping blocks to catalog names, or define select().");
    if (config.entries !== undefined) {
      for (const [name, selection] of Object.entries(record(config.entries, "entries"))) {
        if (Array.isArray(selection)) strings(selection, `entries.${name}`, true);
        else text(selection, `entries.${name}`);
      }
    }
  } else {
    if (config.baseEntries !== undefined)
      invalid("baseEntries requires catalog. Use always for shared sources.");
    if (config.registry !== undefined) {
      record(config.registry, "registry", ["path", "export"]);
      text(config.registry.path, "registry.path");
      if (config.registry.export !== undefined) text(config.registry.export, "registry.export");
      if (config.entries !== undefined) invalid("Choose a registry or explicit entries.");
    } else if (config.entries === undefined) {
      invalid("Choose a registry, explicit entries or a Tailpack catalog config.");
    } else declarations(config.entries, "entries");
    if (config.always !== undefined) declarations(config.always, "always");
  }
  return config;
}

async function importConfig(file) {
  const url = pathToFileURL(file);
  url.searchParams.set("version", String((await stat(file, { bigint: true })).mtimeNs));
  // Keep imports relative to the real file. Scope the ESM format to this config,
  // even in a project whose package.json defaults TypeScript to CommonJS.
  let hook;
  if (file.endsWith(".ts")) {
    if (!modules.registerHooks)
      invalid("Use Node 24 for a TypeScript config or choose a .mjs config.");
    hook = modules.registerHooks({
      load(request, context, next) {
        return next(
          request,
          request === url.href ? { ...context, format: "module-typescript" } : context,
        );
      },
    });
  }
  try {
    return (await import(url.href)).default;
  } catch (cause) {
    if (cause.code === "CW_CONFIG_INVALID") throw cause;
    invalid(
      `Could not import ${path.basename(file)}. Check its default export and imports (${cause.code ?? cause.name}).`,
      cause,
    );
  } finally {
    hook?.deregister();
  }
}

export async function loadConfig({ directory = process.cwd(), config: name } = {}) {
  const root = await realpath(directory);
  const location = await configFile(root, name);
  if (!location) invalid("No Crosswind config found. Run crosswind init or choose --config.");
  const file = await projectFile(root, location, "config");
  const config = defineConfig(await importConfig(file));
  filenames.set(config, path.relative(root, file));
  await projectFile(root, config.css, "css");
  if (config.content.fixture !== undefined)
    await projectFile(root, config.content.fixture, "content.fixture");
  for (const source of config.sources ?? ["src"])
    await projectPattern(root, root, source, "sources");
  return { config, root, file };
}
