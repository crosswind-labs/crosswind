import { readFile, realpath, stat } from "node:fs/promises";
import * as modules from "node:module";
import path from "node:path";
import { parse } from "acorn";
import {
  defineConfig,
  existing,
  inside,
  invalid,
  mappingPath,
  projectFile,
  projectPattern,
  validateTailpack,
} from "./config.mjs";
import { LocalError, readJson } from "./files.mjs";

const extensions = [".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs", ".cts", ".cjs"];
const relative = (root, file) => path.relative(root, file).split(path.sep).join("/") || ".";
const nameOf = (identifier) => identifier.name ?? identifier.value;

// A literal followed by a write or an escape to another function cannot be
// described by its initializer alone. Never run that code to guess the result.
function rejectMutations(node, name, fail) {
  function targets(value) {
    while (value?.type === "MemberExpression") value = value.object;
    return value?.type === "Identifier" && value.name === name;
  }
  const reference = (value) => value?.type === "Identifier" && value.name === name;
  if (
    (node.type === "AssignmentExpression" && (targets(node.left) || reference(node.right))) ||
    ((node.type === "UpdateExpression" || node.operator === "delete") && targets(node.argument)) ||
    (node.type === "VariableDeclarator" && reference(node.init)) ||
    ((node.type === "CallExpression" || node.type === "NewExpression") &&
      node.arguments.some(reference))
  )
    fail(`Cannot verify changes to "${name}" after declaration.`, node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child?.type) rejectMutations(child, name, fail);
    } else if (value?.type) rejectMutations(value, name, fail);
  }
}

function exportedRecord(program, name, fail) {
  const bindings = new Map();
  let target;
  for (const node of program.body) {
    const declaration = node.declaration ?? node;
    if (declaration.type === "VariableDeclaration" && declaration.kind === "const") {
      for (const binding of declaration.declarations) {
        if (binding.id.type !== "Identifier") continue;
        bindings.set(binding.id.name, binding.init);
        if (node.type === "ExportNamedDeclaration" && binding.id.name === name) target = binding.id;
      }
    }
    if (node.type === "ExportNamedDeclaration" && !node.source) {
      const spec = node.specifiers.find((item) => nameOf(item.exported) === name);
      if (spec) target = spec.local;
    }
    if (name === "default" && node.type === "ExportDefaultDeclaration") target = declaration;
  }
  if (!target) fail(`Missing static export "${name}". Check registry.export.`);
  const value = target.type === "Identifier" ? bindings.get(target.name) : target;
  if (value?.type !== "ObjectExpression")
    fail(`"${name}" must export a constant object literal.`, target);
  if (target.type === "Identifier") rejectMutations(program, target.name, fail);
  return value;
}

async function importedFile(root, directory, specifier, node, fail) {
  if (!/^\.{1,2}\//.test(specifier)) fail("Use a relative import for a registry component.", node);
  const base = inside(root, path.resolve(directory, specifier), "registry import");
  const suffix = path.extname(base);
  let candidates;
  if (extensions.includes(suffix)) {
    // Node-style TypeScript source often imports the eventual JavaScript path.
    const aliases =
      suffix === ".js" ? [".ts", ".tsx", ".js"] : suffix === ".mjs" ? [".mts", ".mjs"] : [suffix];
    candidates = aliases.map((extension) => base.slice(0, -suffix.length) + extension);
  } else {
    candidates = extensions.map((extension) => base + extension);
    if ((await existing(base))?.isDirectory())
      candidates.push(...extensions.map((extension) => path.join(base, "index" + extension)));
  }
  const found = await Promise.all(candidates.map(existing));
  const matches = candidates.filter((_, i) => found[i]?.isFile());
  if (!matches.length) fail(`Could not resolve "${specifier}". Check the import path.`, node);
  if (matches.length > 1)
    fail(`Ambiguous import "${specifier}". Include the file extension.`, node);
  return relative(root, await projectFile(root, matches[0], "registry import"));
}

async function readRegistry(root, registry) {
  const file = await projectFile(root, registry.path, "registry.path");
  const mappingFile = relative(root, file);
  function fail(message, node) {
    const loc = node?.loc?.start ?? node?.loc;
    const location = loc ? `:${loc.line}:${loc.column + 1}` : "";
    throw new LocalError(
      "CW_REGISTRY_UNSUPPORTED",
      `${mappingFile}${location}  ${message} Replace registry with explicit entries, for example entries: { "acme/hero": { path: "src/hero.tsx", exports: ["Hero"] } }.`,
      { mappingFile },
    );
  }

  const source = await readFile(file, "utf8");
  let program;
  const options = { ecmaVersion: "latest", sourceType: "module", locations: true };
  try {
    program = parse(source, options);
  } catch (error) {
    if (!/\.[cm]?tsx?$/.test(file)) fail("Cannot parse this registry as static JavaScript.", error);
    if (!modules.stripTypeScriptTypes) invalid("Use Node 24 for a TypeScript registry.");
    try {
      program = parse(modules.stripTypeScriptTypes(source), options);
    } catch (typedError) {
      fail("Cannot parse this registry as erasable TypeScript.", typedError);
    }
  }

  const imports = new Map();
  for (const node of program.body) {
    if (node.type !== "ImportDeclaration") continue;
    for (const spec of node.specifiers)
      if (spec.type === "ImportSpecifier")
        imports.set(spec.local.name, { source: node.source, name: nameOf(spec.imported) });
  }
  const selected = exportedRecord(program, registry.export ?? "blocks", fail);
  const records = new Map();
  const paths = new Map();
  for (const item of selected.properties) {
    if (item.type === "SpreadElement") fail("A spread can override a renderer.", item);
    if (item.computed || item.kind !== "init" || item.method)
      fail("Use static block names and plain properties.", item);
    const name = nameOf(item.key);
    if (typeof name !== "string" || !name.trim() || name === "__proto__")
      fail("A block name must be a nonempty string.", item);
    if (records.has(name)) fail(`Duplicate block "${name}".`, item);
    const binding = item.value.type === "Identifier" && imports.get(item.value.name);
    if (!binding) fail(`"${name}" must reference a named import directly.`, item.value);
    const specifier = binding.source.value;
    if (!paths.has(specifier))
      paths.set(
        specifier,
        await importedFile(root, path.dirname(file), specifier, binding.source, fail),
      );
    records.set(name, { path: paths.get(specifier), exports: [binding.name] });
  }
  if (!records.size) fail("The renderer registry is empty.", selected);
  return { declarations: Object.fromEntries(records), mappingFile };
}

async function checkInputs(tailpack, directory, root) {
  const checked = new Set();
  for (const [name, entry] of Object.entries(tailpack.entries)) {
    if (!checked.has(entry.path)) {
      await projectFile(root, path.resolve(directory, entry.path), `entries.${name}.path`);
      checked.add(entry.path);
    }
    for (const source of entry.sources ?? [])
      await projectPattern(root, directory, source, `entries.${name}.sources`);
  }
  if (tailpack.resolve?.tsconfig)
    await projectFile(root, path.resolve(directory, tailpack.resolve.tsconfig), "resolve.tsconfig");
  for (const target of Object.values(tailpack.resolve?.aliases ?? {}))
    await projectPattern(root, directory, target, "resolve.aliases");
  for (const override of tailpack.resolve?.overrides ?? [])
    for (const target of [override.from, override.to, override.imported_from])
      if (target) await projectPattern(root, directory, target, "resolve.overrides");
}

async function fromCatalog(config, root) {
  const file = await projectFile(root, config.catalog, "catalog");
  const tailpack = await readJson(file);
  validateTailpack(tailpack);
  const base = inside(root, path.resolve(path.dirname(file), tailpack.root ?? "."), "catalog root");
  const directory = inside(root, await realpath(base), "catalog root");
  if (!(await stat(directory)).isDirectory()) invalid("Tailpack root must be a directory.");
  await checkInputs(tailpack, directory, root);
  const entries = config.entries ?? {};
  const baseEntries = config.baseEntries ?? [];
  for (const name of [...baseEntries, ...Object.values(entries).flat()])
    if (!Object.hasOwn(tailpack.entries, name))
      invalid(`Unknown entry "${name}" in ${config.catalog}. Check entries and baseEntries.`);
  return {
    tailpack: { ...tailpack, root: relative(root, directory) },
    entries,
    baseEntries,
    mappingFile: mappingPath(config),
  };
}

export async function resolveEntries(config, root) {
  root = await realpath(root);
  defineConfig(config);
  if (config.catalog !== undefined) return fromCatalog(config, root);
  const { declarations, mappingFile } = config.registry
    ? await readRegistry(root, config.registry)
    : { declarations: config.entries, mappingFile: mappingPath(config) };
  const baseEntries = Object.keys(config.always ?? {});
  for (const name of baseEntries)
    if (Object.hasOwn(declarations, name))
      invalid(
        `Shared entry "${name}" also names a block in ${mappingFile}. Rename the shared entry.`,
      );
  const tailpack = {
    version: 1,
    root: ".",
    entries: { ...config.always, ...declarations },
    ...(config.resolve !== undefined && { resolve: config.resolve }),
  };
  validateTailpack(tailpack);
  await checkInputs(tailpack, root, root);
  return {
    tailpack,
    baseEntries,
    mappingFile,
    entries: Object.fromEntries(Object.keys(declarations).map((name) => [name, name])),
  };
}
