import valueParser from "postcss-value-parser";
import { compile, Features } from "tailwindcss-v4";
import tailwind from "tailwindcss-v4/package.json" with { type: "json" };
import { assertSeparator, configurationError } from "./configuration.mjs";

// Published CSS has a new origin and path. Never silently rebase a local asset.
export function checkUrls(value) {
  if (!/url\s*\(/i.test(value)) return;
  valueParser(value).walk((node) => {
    if (node.type !== "function" || node.value.toLowerCase() !== "url") return;
    const url = node.nodes[0]?.value;
    if (!url || !/^(?:https?:|data:|\/|#)/i.test(url))
      throw configurationError(
        "RELATIVE_TAILWIND_ASSET",
        `Use a public URL or data URI for ${url ?? value} before preparing this release.`,
      );
  });
}

export async function compileCandidates({
  config,
  css,
  candidates,
  tailwindVersion,
  stylesheets,
  plugins,
}) {
  if (tailwindVersion !== tailwind.version)
    throw new Error(
      "Compiler version mismatch. Rebuild the release with its pinned Tailwind version.",
    );
  assertSeparator(config?.separator);
  if (config && Object.keys(config).length)
    throw configurationError(
      "UNSUPPORTED_TAILWIND_CONFIG",
      "Tailwind 4 releases use CSS configuration. Move your configuration to @theme and @plugin in the input CSS.",
    );
  const started = performance.now();
  // A Tailwind 4 builder is additive. Creating a fresh one is essential for removal and undo.
  const builder = await compile(css, {
    async loadStylesheet(path) {
      if (!Object.hasOwn(stylesheets, path)) throw new Error(`Missing bundled stylesheet ${path}.`);
      return { path, base: "", content: stylesheets[path] };
    },
    async loadModule(path, _base, kind) {
      if (kind !== "plugin" || !plugins || !Object.hasOwn(plugins, path))
        throw new Error(`Missing bundled plugin ${path}.`);
      const plugin = plugins[path];
      return { path, base: "", module: plugin.default ?? plugin };
    },
  });
  // A reference-only stylesheet has no utility injection point.
  if (!(builder.features & Features.Utilities))
    throw configurationError(
      "MISSING_TAILWIND_UTILITIES",
      'Include @import "tailwindcss" or @tailwind utilities in the input CSS.',
    );
  if (builder.sources.length || (builder.root && builder.root !== "none"))
    throw configurationError(
      "UNSUPPORTED_TAILWIND_SOURCE",
      "Use source(none) and select classes through Tailpack or the CMS selector.",
    );
  const output = builder.build([...new Set(candidates)].sort());
  checkUrls(output);
  return { css: output, buildMs: Math.round(performance.now() - started) };
}
