import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

export async function packPackage(name, directory) {
  const { name: packageName, version } = JSON.parse(
    await readFile(join(root, "packages", name, "package.json"), "utf8"),
  );
  execFileSync("pnpm", ["--filter", packageName, "pack", "--pack-destination", directory], {
    cwd: root,
  });
  return { name: packageName, archive: join(directory, `crosswindcss-${name}-${version}.tgz`) };
}

// The consumer installs its chosen adapter. Overrides resolve its declared dependencies to local archives.
export async function installAdapter(directory, adapter, shared, frameworkPackages = []) {
  // Every Cloud client imports the same browser-safe protocol. Use its archive
  // even when testing a reader several levels up the dependency tree.
  if (
    shared.some((pkg) => pkg.name === "@crosswindcss/cloud") &&
    !shared.some((pkg) => pkg.name === "@crosswindcss/protocol")
  ) {
    shared = [...shared, await packPackage("protocol", directory)];
  }
  const overrides = Object.fromEntries(
    shared.map(({ name, archive }) => [name, `file:${archive}`]),
  );
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "crosswind-test-app",
      private: true,
      version: "1.0.0",
      type: "module",
      overrides,
    }),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      ...(frameworkPackages.length ? ["--prefer-online"] : ["--offline", "--ignore-scripts"]),
      adapter.archive,
      ...frameworkPackages,
    ],
    { cwd: directory, stdio: "inherit" },
  );
  const lock = JSON.parse(await readFile(join(directory, "package-lock.json"), "utf8"));
  const installed = Object.keys(lock.packages)
    .map((path) => path.split("node_modules/").at(-1))
    .filter((name) => name.startsWith("@crosswindcss/"));
  assert.deepEqual(installed.sort(), [adapter, ...shared].map(({ name }) => name).sort());
}
