// This is the only step that knows the layout of the Crosswind repository.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, renameSync, rmSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const root = process.env.FIELD_ARCHIVE_ROOT ?? resolve(app, "../..");
const run = (cmd, args, cwd, env = process.env) =>
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
const registry = process.argv[2] === "--registry";
if (process.argv.length > (registry ? 3 : 2)) throw Error("Use pack.mjs [--registry].");
const stage = mkdtempSync(join(app, ".packages-"));
const into = join(app, ".packages");
const versions = JSON.parse(readFileSync(join(app, "versions.json")));
function unpack(name, version, dir, build) {
  mkdirSync(dir, { recursive: true });
  const pkg = "@crosswindcss/" + name;
  if (registry || !build)
    run(
      "npm",
      [
        "pack",
        "--registry=https://registry.npmjs.org",
        "--ignore-scripts",
        pkg + "@" + version,
        "--silent",
      ],
      stage,
    );
  else build(pkg);
  const archive = join(stage, `crosswindcss-${name}-${version}.tgz`);
  if (
    !build &&
    createHash("sha256").update(readFileSync(archive)).digest("hex") !==
      versions.tailpackSha256[name]
  )
    throw Error("Unrecognized Tailpack archive for " + pkg);
  run("tar", ["-xzf", archive, "--strip-components=1", "-C", dir], stage);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json")));
  if (manifest.name !== pkg || manifest.version !== version)
    throw Error("Unexpected archive for " + pkg);
  rmSync(archive);
}

try {
  for (const [name, version] of Object.entries(versions.npm)) {
    unpack(name, version, join(stage, name), (pkg) =>
      run("pnpm", ["--filter", pkg, "pack", "--pack-destination", stage], root),
    );
  }
  // Exercise the published launcher and its actual platform package. The
  // platform-specific optional dependency stays out of the app's npm lock.
  const target = process.platform + "-" + process.arch;
  const scanner = join(stage, "scanner/node_modules/@crosswindcss");
  unpack("tailpack", versions.tailpack, join(scanner, "tailpack"));
  unpack("tailpack-" + target, versions.tailpack, join(scanner, "tailpack-" + target));
  if (registry) {
    run(
      "composer",
      [
        "create-project",
        "--no-plugins",
        "--no-scripts",
        "--no-install",
        "--prefer-dist",
        "crosswind/wordpress",
        "wordpress",
        versions.wordpress,
      ],
      stage,
    );
  } else {
    run(
      "composer",
      [
        "archive",
        "--format=zip",
        "--file=adapter",
        "--dir=" + stage,
        "--no-plugins",
        "--no-scripts",
      ],
      join(root, "packages/wordpress"),
    );
    run("unzip", ["-q", "adapter.zip", "-d", "wordpress"], stage);
    rmSync(join(stage, "adapter.zip"));
  }
  const composer = JSON.parse(readFileSync(join(stage, "wordpress/composer.json")));
  if (composer.name !== "crosswind/wordpress") throw Error("Unexpected WordPress package.");
  rmSync(into, { recursive: true, force: true });
  renameSync(stage, into);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
