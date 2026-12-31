import { build } from "esbuild";
import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateRuntime } from "./validate-runtime.mjs";
import { tailwindPreflight } from "./preflight.mjs";

async function bundle(options, resolveDir, plugins = []) {
  let result;
  try {
    result = await build({
      ...options,
      bundle: true,
      platform: "node",
      target: "node24",
      format: "cjs",
      write: false,
      minify: true,
      legalComments: "inline",
      metafile: true,
      logLevel: "silent",
      logOverride: {
        "unsupported-require-call": "warning",
        "unsupported-dynamic-import": "warning",
      },
      plugins: [tailwindPreflight, ...plugins],
    });
  } catch (error) {
    const problem = error.errors?.[0];
    if (problem?.detail instanceof Error) throw problem.detail;
    if (problem?.text.includes('No loader is configured for ".node"'))
      throw new Error("NATIVE_DEPENDENCIES_REQUIRE_ARCHITECTURE_SUPPORT");
    if (problem?.id === "unresolved-import" || problem?.text.startsWith("Could not resolve ")) {
      const directory =
        problem.location?.file && !problem.location.file.startsWith("crosswind:")
          ? dirname(resolve(problem.location.file))
          : resolveDir;
      throw Object.assign(new Error("UNRESOLVED_RUNTIME_IMPORT"), {
        detail: `${problem.text} from ${directory}`,
      });
    }
    throw error;
  }
  // Tailwind and PostCSS carry optional config loaders. Check the runtime
  // itself, including authoring files imported relative to the entry.
  const dynamic = result.warnings.find(
    ({ id, location }) =>
      ["unsupported-require-call", "unsupported-dynamic-import"].includes(id) &&
      (location?.file.startsWith("crosswind:") ||
        (options.stdin && !/(^|[/\\])node_modules[/\\]/.test(location?.file))),
  );
  if (dynamic)
    throw Object.assign(new Error("DYNAMIC_RUNTIME_IMPORT"), {
      detail: `Use a literal import in ${dynamic.location.file} at line ${dynamic.location.line}.`,
    });
  const externals = Object.values(result.metafile.outputs).flatMap((output) =>
    output.imports
      .filter((item) => item.external && !isBuiltin(item.path))
      .map((item) => item.path),
  );
  if (externals.length)
    throw new Error(`RELEASE_HAS_EXTERNAL_DEPENDENCIES:${[...new Set(externals)].join(",")}`);
  if (Object.keys(result.metafile.inputs).some((path) => path.endsWith(".node")))
    throw new Error("NATIVE_DEPENDENCIES_REQUIRE_ARCHITECTURE_SUPPORT");
  return result.outputFiles[0].text;
}

// Capture relative imports at the source before the artifact moves to dist/.
export async function bundleRuntime(source, file, { legacy = false, version } = {}) {
  const resolveDir = dirname(resolve(file));
  const runtime = await bundle(
    {
      // Legacy v1 runtimes may rely on a compiler-supplied plugin.
      nodePaths: legacy ? [fileURLToPath(new URL("../node_modules", import.meta.url))] : [],
      stdin: { contents: source, resolveDir, sourcefile: resolve(file), loader: "js" },
    },
    resolveDir,
  );
  validateRuntime(runtime, version);
  return runtime;
}

export function bundleRelease(artifact, resolveDir) {
  const { catalog, css, compiler, baselineBytes, baselineGzipBytes } = artifact;
  // Traces and source paths stay with the authoring input.
  const entries = Object.fromEntries(
    Object.entries(catalog.entries).map(([name, { candidates }]) => [name, { candidates }]),
  );
  const input = JSON.stringify({
    catalog: { schema_version: catalog.schema_version, entries },
    css,
    compiler,
    baselineBytes,
    baselineGzipBytes,
  });
  const modules = {
    name: "crosswind-inputs",
    setup(builder) {
      builder.onResolve({ filter: /^crosswind:compiler$/ }, () => ({
        path: fileURLToPath(
          new URL(compiler.tailwind === "4.3.5" ? "./v4.mjs" : "./v3.mjs", import.meta.url),
        ),
      }));
      builder.onResolve({ filter: /^crosswind:(input|runtime)$/ }, ({ path }) => ({
        path,
        namespace: "crosswind",
      }));
      builder.onLoad({ filter: /^crosswind:runtime$/, namespace: "crosswind" }, () => ({
        contents: artifact.runtime,
        resolveDir,
        loader: "js",
      }));
      builder.onLoad({ filter: /^crosswind:input$/, namespace: "crosswind" }, () => ({
        contents: input,
        loader: "json",
      }));
    },
  };
  return bundle(
    {
      entryPoints: [fileURLToPath(new URL("./portable-entry.mjs", import.meta.url))],
    },
    resolveDir,
    [modules],
  );
}

/** Bundle the v3 executor for an indexed release without evaluating a site. */
export function bundleStyleLibrary() {
  return bundle(
    { entryPoints: [fileURLToPath(new URL("./library-entry.mjs", import.meta.url))] },
    import.meta.dirname,
  );
}
