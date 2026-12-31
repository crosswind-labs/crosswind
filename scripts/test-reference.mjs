// Install the example outside the checkout. Neither npm nor Composer can
// resolve a missing package by walking up to the workspace.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: flags } = parseArgs({
  options: {
    registry: { type: "boolean" },
    bundle: { type: "boolean" },
    "install-browser": { type: "boolean" },
  },
});
const root = resolve(import.meta.dirname, "..");
const example = join(root, "examples/wordpress-next");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const changed = () =>
  Boolean(
    git(
      "status",
      "--porcelain",
      "--",
      "examples/wordpress-next",
      "packages",
      "licenses",
      "scripts",
      "package.json",
      "pnpm-lock.yaml",
    ),
  );
let dirty = changed();
if (flags.bundle && dirty) throw Error("Commit the release inputs before building a bundle.");
const scratch = await mkdtemp(join(tmpdir(), "crosswind-consumer-"));
const dest = join(scratch, "app");
const packed = join(scratch, "example.tar.gz");
let sha256;
let completed = false;
const mode = flags.registry ? "registry" : "archives";
const output = join(example, "test-results", mode + ".json");
const archive = join(
  dirname(output),
  `field-notes-${mode}-${process.platform}-${process.arch}.tar.gz`,
);
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", COPYFILE_DISABLE: "1" };
delete env.NODE_PATH;
delete env.FIELD_ARCHIVE_ROOT;
const run = (bin, args, settings = env) =>
  execFileSync(bin, args, { cwd: dest, env: settings, stdio: "inherit" });

try {
  await mkdir(dest);
  await mkdir(dirname(output), { recursive: true });
  await rm(output, { force: true });
  if (flags.bundle) await rm(archive, { force: true });
  const files = execFileSync("git", ["ls-files", "-z", "--", "."], {
    cwd: example,
    encoding: "utf8",
  });
  for (const file of files.split("\0").filter(Boolean)) {
    await mkdir(dirname(join(dest, file)), { recursive: true });
    await cp(join(example, file), join(dest, file));
  }
  console.log("Installing Field Notes from " + mode);
  if (flags.registry) run(process.execPath, ["scripts/pack.mjs", "--registry"]);
  else run(process.execPath, ["scripts/pack.mjs"], { ...env, FIELD_ARCHIVE_ROOT: root });
  if (flags.bundle) {
    // Freeze the same install inputs the test is about to use. Exclude all
    // dependency trees, generated site data and credentials from the checkout.
    await cp(join(root, "licenses/APACHE-2.0.txt"), join(dest, "LICENSE"));
    await cp(join(root, "licenses/NOTICE.txt"), join(dest, "NOTICE"));
    run("tar", ["-czf", packed, "."]);
    sha256 = createHash("sha256")
      .update(await readFile(packed))
      .digest("hex");
    await rm(dest, { recursive: true });
    await mkdir(dest);
    run("tar", ["-xzf", packed]);
  }
  run("npm", ["ci", "--ignore-scripts"]);
  // Host and Publisher power this test lab. Routes must work without their storage clients.
  const { packages } = JSON.parse(await readFile(join(dest, "package-lock.json"), "utf8"));
  for (const [name, entry] of Object.entries(packages)) {
    if (/node_modules\/(?:@crosswindcss\/publisher|@aws-sdk\/client-s3)$/.test(name) && !entry.dev)
      throw new Error("The frontend must not install " + name + " in production.");
  }
  run("composer", ["install", "--prefer-dist", "--no-interaction", "--no-plugins", "--no-scripts"]);
  if (flags["install-browser"])
    run(process.execPath, [
      "node_modules/playwright/cli.js",
      "install",
      "--with-deps",
      "--only-shell",
      "chromium",
    ]);
  run("npm", ["run", "fixture"]);
  run("npm", ["test"]);
  dirty ||= changed() || git("rev-parse", "HEAD") !== commit;
  if (flags.bundle && dirty) throw Error("Release inputs changed during the test. Run it again.");
  if (flags.bundle) {
    await cp(packed, archive);
    console.log("Verified bundle:", archive, sha256);
  }
  completed = true;
} finally {
  try {
    const report = await readFile(join(dest, "test-results/proof.json"), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return '{"passed":false,"evidence":[]}';
    });
    const proof = JSON.parse(report);
    await writeFile(
      output,
      JSON.stringify(
        { ...proof, mode, commit, dirty, sha256, passed: completed && proof.passed },
        null,
        2,
      ) + "\n",
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
