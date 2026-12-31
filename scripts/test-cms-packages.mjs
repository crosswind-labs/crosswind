// Exercise each published-content reader from its archive in an isolated consumer.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installAdapter, packPackage } from "./fixtures/packages.mjs";

const root = resolve(import.meta.dirname, "..");
const providers = ["contentful", "payload", "sanity", "storyblok", "strapi"];
const dir = await mkdtemp(join(tmpdir(), "crosswind-cms-packages-"));
try {
  const cloud = await packPackage("cloud", dir);
  const cms = await packPackage("cms", dir);
  const consumer = join(dir, "selector");
  await mkdir(consumer);
  await installAdapter(consumer, cms, [cloud]);
  await copyFile(
    join(root, "packages/cms/test/selector.test.mjs"),
    join(consumer, "selector.test.mjs"),
  );
  execFileSync(process.execPath, ["--test", "selector.test.mjs"], {
    cwd: consumer,
    stdio: "inherit",
  });
  for (const name of providers) {
    const cwd = join(dir, name);
    await mkdir(cwd);
    const adapter = await packPackage(name, dir);
    await installAdapter(cwd, adapter, [cloud, cms]);
    await copyFile(join(root, "packages", name, "test/index.test.mjs"), join(cwd, "reader.test.mjs"));
    execFileSync(process.execPath, ["--test", "reader.test.mjs"], { cwd, stdio: "inherit" });
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
