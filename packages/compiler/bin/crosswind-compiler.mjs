#!/usr/bin/env node
import { parseArgs } from "node:util";
import { mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseCompilerInput } from "@crosswindcss/protocol";
import { captureStyles } from "../src/styles.mjs";
import { validateV3Styles } from "../src/v3-styles.mjs";
import { bundleRuntime } from "../src/bundle.mjs";
import { prepare, readAssets } from "../src/managed.mjs";
async function input(file, limit) {
  const handle = await open(path.resolve(file), "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error("INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR");
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("INPUT_CHANGED_DURING_READ");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
async function output(file, value, replace, limitError) {
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > 32 * 1024 * 1024) throw new Error(limitError);
  const pathToFile = path.resolve(file);
  await mkdir(path.dirname(pathToFile), { recursive: true });
  await writeFile(pathToFile, bytes, { flag: replace ? "w" : "wx" });
}

try {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: "string" },
      catalog: { type: "string" },
      runtime: { type: "string" },
      tailwind: { type: "string" },
      "style-inputs": { type: "string" },
      css: { type: "string" },
      site: { type: "string" },
      release: { type: "string" },
      lockfile: { type: "string" },
      output: { type: "string" },
      assets: { type: "string" },
      "resolve-dir": { type: "string" },
      replace: { type: "boolean" },
      help: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  if (v.help || !positionals.length) {
    console.log(
      "crosswind-compiler artifact --catalog <catalog.json> --runtime <runtime.cjs> --css <input.css> [--tailwind 3.4.4|4.3.5] [--style-inputs blocks-and-candidates-v1] --site <id> --release <id> --output <compiler.json> [--replace]\ncrosswind-compiler prepare --file <compiler.json> --lockfile <lock> --output <release.json> [--assets <dir>] [--resolve-dir <legacy-runtime-dir>] [--replace] [--json]\nThe artifact command resolves imports from the runtime source file.",
    );
  } else if (positionals[0] === "artifact") {
    if (!v.catalog || !v.runtime || !v.css || !v.site || !v.release || !v.output)
      throw new Error("ARTIFACT_INPUTS_REQUIRED");
    if (![v.site, v.release].every((id) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id)))
      throw new Error("INVALID_IDENTIFIER");
    const catalog = JSON.parse((await input(v.catalog, 16 * 1024 * 1024)).toString("utf8"));
    if (
      !catalog ||
      typeof catalog.entries !== "object" ||
      !catalog.entries ||
      Array.isArray(catalog.entries)
    )
      throw new Error("INVALID_CATALOG");
    if (v.tailwind !== undefined && !["3.4.4", "4.3.5"].includes(v.tailwind))
      throw new Error("UNSUPPORTED_TAILWIND_VERSION");
    let artifact = {
      format: "crosswind-compiler",
      version: 1,
      site: v.site,
      release: v.release,
      catalog,
      runtime: (await input(v.runtime, 8 * 1024 * 1024)).toString("utf8"),
      ...(v["style-inputs"] !== undefined ? { styleInputs: v["style-inputs"] } : {}),
      css: (await input(v.css, 8 * 1024 * 1024)).toString("utf8"),
      compiler: { tailwind: v.tailwind ?? "3.4.4" },
    };
    if (artifact.compiler.tailwind === "4.3.5")
      artifact = await captureStyles(artifact, path.dirname(path.resolve(v.css)));
    else validateV3Styles(artifact.css);
    artifact.runtime = await bundleRuntime(artifact.runtime, v.runtime, {
      version: artifact.compiler.tailwind,
    });
    try {
      parseCompilerInput(artifact);
    } catch {
      throw new Error("INVALID_COMPILER_ARTIFACT");
    }
    await output(v.output, artifact, v.replace, "ARTIFACT_TOO_LARGE");
    console.log(
      JSON.stringify({
        created: true,
        file: path.resolve(v.output),
        release: v.release,
      }),
    );
  } else {
    if (
      positionals[0] !== "prepare" ||
      !v.file ||
      !v.lockfile ||
      !v.output ||
      v.tailwind !== undefined ||
      v["style-inputs"] !== undefined
    )
      throw new Error("PREPARE_PATHS_REQUIRED");
    const artifact = JSON.parse((await input(v.file, 32 * 1024 * 1024)).toString("utf8"));
    const pkg = await prepare(
      artifact,
      await input(v.lockfile, 16 * 1024 * 1024),
      "public-compiler",
      v.assets ? await readAssets(path.resolve(v.assets)) : undefined,
      v["resolve-dir"] ?? path.dirname(path.resolve(v.file)),
    );
    await output(v.output, pkg, v.replace, "RELEASE_TOO_LARGE");
    console.log(
      JSON.stringify({
        prepared: true,
        file: path.resolve(v.output),
        release: pkg.release,
      }),
    );
  }
} catch (error) {
  const code = /^[A-Z][A-Z0-9_:.-]{0,180}$/.test(error.message ?? "")
    ? error.message
    : error.code === "EEXIST"
      ? "OUTPUT_ALREADY_EXISTS"
      : error.detail && error.code
        ? error.code
        : "COMPILER_PREPARATION_FAILED";
  console.error(JSON.stringify({ ok: false, error: { code, detail: error.detail } }));
  process.exitCode = 1;
}
