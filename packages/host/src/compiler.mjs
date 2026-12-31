import { createRequire, isBuiltin } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { validatePackage } from "./artifacts.mjs";

function loadCommonJS(code, filename, require) {
  const module = { exports: {} };
  new Function("module", "exports", "require", "__filename", "__dirname", code)(
    module,
    module.exports,
    require,
    filename,
    dirname(filename),
  );
  return module.exports;
}

// Old authoring inputs may refer to dependencies installed alongside the runtime.
async function compileInput(input, snapshot, resolveDir) {
  const { compileRuntime } = await import("@crosswindcss/compiler");
  const filename = resolve(resolveDir, "crosswind-runtime.cjs");
  const runtime = loadCommonJS(input.runtime, filename, createRequire(filename));
  const { css, metadata } = await compileRuntime(input, runtime, snapshot);
  return { css, metadata };
}

const require = createRequire(import.meta.url);
function requireBuiltin(specifier) {
  if (!isBuiltin(specifier))
    throw new Error(`Prepared release requires an unbundled dependency: ${specifier}.`);
  return require(specifier);
}

async function compileRelease(release, snapshot, directory) {
  // parseCompilerArtifact already restricted every path to assets/ descendants.
  for (const [key, data] of Object.entries(release.assets ?? {})) {
    const file = join(directory, key);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(data, "base64"), { flag: "wx" });
  }
  const filename = join(directory, "crosswind-release.cjs");
  const runtime = loadCommonJS(release.executable, filename, requireBuiltin);
  if (typeof runtime?.compile !== "function")
    throw new Error("Prepared release must export compile(snapshot).");
  const result = await runtime.compile(snapshot);
  // The first v1 executables returned CSS directly or { css, buildMs }.
  if (typeof result === "string") return { css: result, metadata: {} };
  if (typeof result?.css !== "string") throw new Error("Prepared release did not return CSS.");
  const metadata = { ...result.metadata };
  if (result.buildMs !== undefined) metadata.buildMs = result.buildMs;
  return { css: result.css, metadata };
}

// The parent owns the directory so terminating a worker also removes its assets.
export async function withReleaseDirectory(artifact, run) {
  if (artifact?.format !== "crosswind-managed-release") return run();
  const directory = await mkdtemp(join(tmpdir(), "crosswind-release-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function compileTrusted(input, snapshot, directory, resolveDir = import.meta.dirname) {
  const artifact = validatePackage(input);
  if (snapshot?.site !== undefined && snapshot.site !== artifact.site)
    throw new Error("Compiler package belongs to a different site.");
  switch (artifact.format) {
    case "crosswind-compiler":
      return compileInput(artifact, snapshot, resolveDir);
    case "crosswind-managed-release":
      return compileRelease(artifact, snapshot, directory);
  }
}

/** Both v1 formats contain trusted application code. */
export class TrustedNodeCompiler {
  constructor({ trusted = false, resolveDir = import.meta.dirname } = {}) {
    if (trusted !== true)
      throw new Error(
        "Enable trusted compiler execution explicitly, or provide an isolated compiler adapter.",
      );
    this.resolveDir = resolveDir;
  }
  async compile(input, snapshot, { signal } = {}) {
    signal?.throwIfAborted();
    return withReleaseDirectory(input, (directory) => {
      signal?.throwIfAborted();
      return compileTrusted(input, snapshot, directory, this.resolveDir);
    });
  }
}
