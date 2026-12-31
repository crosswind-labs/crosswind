import { parseCompilerInput, parsePreparedRelease } from "@crosswindcss/protocol";
import { bundleRelease, bundleRuntime } from "./bundle.mjs";
import { captureStyles } from "./styles.mjs";
import { validateV3Styles } from "./v3-styles.mjs";
import { readdir, lstat, open } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
// The portable release format can be used by any managed or self-hosted runner.
// Keep preparation independent of the Cloud client and its transport.
class Fault extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function prepare(
  artifact,
  lockfile,
  source = "customer-ci",
  assets,
  resolveDir = process.cwd(),
) {
  try {
    parseCompilerInput(artifact);
  } catch (cause) {
    throw new Error("UNSUPPORTED_COMPILER_ARTIFACT", { cause });
  }
  const directory = resolve(resolveDir);
  if (artifact.compiler.tailwind === "4.3.5") artifact = await captureStyles(artifact, directory);
  else validateV3Styles(artifact.css);
  const runtime = await bundleRuntime(artifact.runtime, join(directory, "crosswind-runtime.cjs"), {
    legacy: true,
    version: artifact.compiler.tailwind,
  });
  const executable = await bundleRelease({ ...artifact, runtime }, directory);
  return parsePreparedRelease({
    version: 1,
    format: "crosswind-managed-release",
    site: artifact.site,
    release: artifact.release,
    ...(artifact.styleInputs ? { styleInputs: artifact.styleInputs } : {}),
    executable,
    architecture: "portable",
    ...(assets ? { assets } : {}),
    compiler: { tailwind: artifact.compiler.tailwind, node: 24 },
    provenance: { lockfileSha256: hash(lockfile), source },
  });
}
async function readAssets(directory) {
  const assets = {};
  const maxBytes = 20 * 1024 * 1024;
  let total = 0,
    count = 0,
    directories = 0;
  async function visit(relative = "", depth = 0) {
    if (depth > 16 || ++directories > 512) throw new Fault("RELEASE_ASSET_LIMIT");
    const names = await readdir(join(directory, relative));
    if (names.length > 768) throw new Fault("RELEASE_ASSET_LIMIT");
    for (const name of names.sort()) {
      const path = join(relative, name),
        stat = await lstat(join(directory, path));
      if (stat.isSymbolicLink()) throw new Fault("RELEASE_ASSET_SYMLINK_NOT_ALLOWED");
      if (stat.isDirectory()) await visit(path, depth + 1);
      else if (stat.isFile()) {
        if (++count > 256 || stat.size > maxBytes - total) throw new Fault("RELEASE_ASSET_LIMIT");
        const handle = await open(join(directory, path), "r");
        try {
          if (!(await handle.stat()).isFile())
            throw new Fault("RELEASE_ASSET_MUST_BE_REGULAR_FILE");
          const data = Buffer.alloc(Math.min(stat.size + 1, maxBytes - total + 1));
          let size = 0;
          while (size < data.length) {
            const chunk = await handle.read(data, size, data.length - size, size);
            if (!chunk.bytesRead) break;
            size += chunk.bytesRead;
          }
          if (size > stat.size) throw new Fault("RELEASE_ASSET_LIMIT");
          total += size;
          assets[`assets/${path.split(sep).join("/")}`] = data.subarray(0, size).toString("base64");
        } finally {
          await handle.close();
        }
      } else throw new Fault("RELEASE_ASSET_MUST_BE_REGULAR_FILE");
    }
  }
  await visit();
  return assets;
}
export { prepare, readAssets };
export { bundleStyleLibrary } from "./bundle.mjs";
