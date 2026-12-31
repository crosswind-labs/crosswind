import { open } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import postcss from "postcss";
import { configurationError } from "./configuration.mjs";
import { checkUrls, compileCandidates } from "./v4.mjs";

const require = createRequire(import.meta.url);
const maxBytes = 8 * 1024 * 1024;
const maxFiles = 256;
const builtIn = /^tailwindcss(?:\/(?:index|preflight|theme|utilities)(?:\.css)?)?$/;

function resolveSource(id, directory, plugin) {
  if (!plugin && builtIn.test(id))
    return require.resolve(
      id === "tailwindcss"
        ? "tailwindcss-v4/index.css"
        : id.replace("tailwindcss/", "tailwindcss-v4/"),
    );
  if (!directory)
    throw configurationError(
      "MISSING_TAILWIND_SOURCE",
      `Build an artifact with --css to bundle ${id} from its source directory.`,
    );
  try {
    const path = createRequire(join(directory, "input.css")).resolve(id);
    if ((plugin && !isBuiltin(path)) || path.endsWith(".css")) return path;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND" && error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED")
      throw error;
  }
  throw configurationError(
    "UNRESOLVED_TAILWIND_IMPORT",
    `Cannot resolve ${id} from ${directory}. Use a literal CSS file or plugin module.`,
  );
}

function inspect(source) {
  const root = postcss.parse(source);
  const references = [];
  let utilities = false;
  root.walkDecls((declaration) => checkUrls(declaration.value));
  root.walkAtRules((rule) => {
    if (rule.name === "config")
      throw configurationError(
        "UNSUPPORTED_TAILWIND_CONFIG",
        "Move @config values to @theme and @plugin in the input CSS.",
      );
    if (
      (rule.name === "source" && !/^(?:not\s+)?inline\(/.test(rule.params)) ||
      (["import", "tailwind"].includes(rule.name) && /\bsource\((?!none\))/.test(rule.params))
    )
      throw configurationError(
        "UNSUPPORTED_TAILWIND_SOURCE",
        "Remove file-based @source entries and use source(none). Crosswind supplies the selected candidates.",
      );
    if (rule.name === "tailwind" && /^utilities(?:\s|$)/.test(rule.params)) utilities = true;
    if (!["import", "reference", "plugin"].includes(rule.name)) return;
    const match = /^(['"])([^'"\\\r\n]+)\1(?:\s|$)/.exec(rule.params);
    if (!match)
      throw configurationError(
        "UNSUPPORTED_TAILWIND_IMPORT",
        `Use a literal quoted path in @${rule.name} ${rule.params}.`,
      );
    references.push({ rule, id: match[2], plugin: rule.name === "plugin" });
  });
  return { root, references, utilities };
}

// Follow the CSS graph once at the source. Replace paths with stable IDs so a
// portable release can use Tailwind's own import, layer and prefix handling.
export async function collectStyles(source, directory, captured) {
  const stylesheets = Object.create(null);
  const plugins = new Map();
  const files = new Map();
  const pending = new Set();
  let bytes = Buffer.byteLength(source);
  let utilities = false;
  const limit = () =>
    configurationError(
      "TAILWIND_STYLESHEET_LIMIT",
      "Use at most 256 imports, 32 nested stylesheets and 8 MiB of source CSS.",
    );

  async function readStyle(path) {
    if (captured) {
      if (!Object.hasOwn(captured.stylesheets, path))
        throw configurationError(
          "MISSING_TAILWIND_IMPORT",
          `Rebuild the artifact to include stylesheet ${path}.`,
        );
      return captured.stylesheets[path];
    }
    const handle = await open(path, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxBytes - bytes) throw limit();
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  async function visit(text, base) {
    if (pending.size > 32 || bytes > maxBytes) throw limit();
    const parsed = inspect(text);
    utilities ||= parsed.utilities;
    for (const { rule, id, plugin } of parsed.references) {
      const path = captured ? id : resolveSource(id, base, plugin);
      if (plugin) {
        if (captured && !captured.plugins?.includes(id))
          throw configurationError(
            "MISSING_TAILWIND_PLUGIN",
            `Rebuild the artifact to include plugin ${id}.`,
          );
        if (!plugins.has(path) && files.size + plugins.size >= maxFiles) throw limit();
        if (!plugins.has(path)) plugins.set(path, captured ? id : `plugin-${plugins.size}.cjs`);
      } else {
        if (pending.has(path))
          throw configurationError(
            "CIRCULAR_TAILWIND_IMPORT",
            `Remove the circular stylesheet import at ${id}.`,
          );
        if (!files.has(path)) {
          if (files.size + plugins.size >= maxFiles) throw limit();
          const name = captured ? id : `sheet-${files.size}.css`;
          files.set(path, name);
          pending.add(path);
          const content = await readStyle(path);
          bytes += Buffer.byteLength(content);
          stylesheets[name] = await visit(content, dirname(path));
          pending.delete(path);
        }
      }
      rule.params =
        JSON.stringify(plugin ? plugins.get(path) : files.get(path)) +
        rule.params.slice(id.length + 2);
    }
    return parsed.root.toString();
  }
  const css = await visit(source, directory);
  if (!utilities)
    throw configurationError(
      "MISSING_TAILWIND_UTILITIES",
      'Include @import "tailwindcss" or @tailwind utilities in the input CSS.',
    );
  return { css, stylesheets, plugins };
}

// Compile only potential URL utilities during preparation. Values supplied by
// later CMS edits or by a plugin receive the same check on the final output.
function* assetCandidates(catalog) {
  for (const entry of Object.values(catalog.entries)) {
    if (!Array.isArray(entry?.candidates)) continue;
    for (const token of entry.candidates)
      if (typeof token === "string" && /url\(/i.test(token)) yield token;
  }
}

export async function captureStyles(artifact, directory) {
  const { compiler } = artifact;
  const captured = compiler.stylesheets ? compiler : undefined;
  const { css, stylesheets, plugins } = await collectStyles(artifact.css, directory, captured);
  // Native validation can run without site code only for plugin-free input.
  if (!plugins.size) {
    try {
      await compileCandidates({
        css,
        stylesheets,
        candidates: assetCandidates(artifact.catalog),
        tailwindVersion: compiler.tailwind,
      });
    } catch (error) {
      if (error.code) throw error;
      throw configurationError("INVALID_TAILWIND_CSS", error.message);
    }
  }
  if (captured) return artifact;
  // Only literal module references reach esbuild. Preparation never evaluates
  // the selector or plugin. The same runtime also works with the raw v1 input.
  const imports = [...plugins].map(
    ([path, key]) => `${JSON.stringify(key)}:require(${JSON.stringify(path)})`,
  );
  const runtime = imports.length
    ? `${artifact.runtime}\n;module.exports.__crosswindPlugins={${imports.join(",")}};`
    : artifact.runtime;
  return {
    ...artifact,
    css,
    runtime,
    compiler: { ...compiler, stylesheets, plugins: [...plugins.values()] },
  };
}
