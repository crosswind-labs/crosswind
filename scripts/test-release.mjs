import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function installScripts(repo) {
  const directory = join(repo, "scripts");
  await mkdir(directory, { recursive: true });
  await cp(new URL("./release.mjs", import.meta.url), join(directory, "release.mjs"));
}

async function replacePackedMetadata(out, file, mutate) {
  const directory = await mkdtemp(join(out, "repack-"));
  const archive = join(out, file);
  try {
    execFileSync("tar", ["-xf", archive, "-C", directory]);
    const path = join(directory, "package/package.json");
    const metadata = JSON.parse(await readFile(path, "utf8"));
    await mutate(metadata, join(directory, "package"));
    await writeFile(path, JSON.stringify(metadata));
    // Match npm's archive layout, which has no explicit directory entries.
    const files = execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).trim().split(/\r?\n/);
    execFileSync("tar", ["-czf", archive, "-C", directory, ...files]);
    const manifestFile = join(out, "release-manifest.json");
    const manifest = JSON.parse(await readFile(manifestFile));
    manifest.files[file] = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    await writeFile(manifestFile, JSON.stringify(manifest));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("release packages a committed tree in dependency order and detects changed archives", async () => {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-release-test-"));
  const repo = join(dir, "repo"),
    out = join(dir, "release");
  const run = (cmd, args) =>
    execFileSync(cmd, args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    await mkdir(join(repo, "packages", "base"), { recursive: true });
    await mkdir(join(repo, "packages", "app"), { recursive: true });
    await mkdir(join(repo, "packages", "wordpress"), { recursive: true });
    await installScripts(repo);
    await writeFile(join(repo, "package.json"), JSON.stringify({ private: true }));
    await writeFile(join(repo, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    await writeFile(
      join(repo, "packages", "base", "package.json"),
      JSON.stringify({ name: "@example/base", version: "1.0.0" }),
    );
    await writeFile(
      join(repo, "packages", "app", "package.json"),
      JSON.stringify({
        name: "@example/app",
        version: "1.0.0",
        files: ["index.mjs"],
        dependencies: { "@example/base": "workspace:*" },
      }),
    );
    await writeFile(join(repo, "packages/app/index.mjs"), "export default 42;");
    await writeFile(
      join(repo, "packages", "wordpress", "composer.json"),
      '{"name":"example/wordpress"}',
    );
    run("git", ["init", "-q"]);
    run("git", ["add", "."]);
    run("git", [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    ]);
    await writeFile(join(repo, "packages", "base", "uncommitted.txt"), "must not be released");
    run(process.execPath, [
      "scripts/release.mjs",
      "prepare",
      "--revision",
      "HEAD",
      "--output",
      out,
    ]);
    // Compare the complete archive, including owner and timestamp headers.
    // Two builds in the same second could otherwise mask a local timestamp.
    const adapter = await readFile(join(out, "artifacts/crosswind-wordpress.tar.gz"));
    const seconds = run("git", ["log", "-1", "--format=%ct"]).trim();
    const expected = execFileSync(
      "git",
      ["archive", "--format=tar.gz", `--mtime=@${seconds}`, "HEAD:packages/wordpress"],
      { cwd: repo },
    );
    assert.deepEqual(adapter, expected);
    const manifestFile = join(out, "release-manifest.json");
    const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    const save = (data) => writeFile(manifestFile, JSON.stringify(data));
    const verify = (...options) =>
      run(process.execPath, ["scripts/release.mjs", "verify", "--output", out, ...options]);
    const [, app] = manifest.npmPublishOrder;
    assert.deepEqual(
      manifest.npmPublishOrder.map((pkg) => pkg.name),
      ["@example/base", "@example/app"],
    );
    assert.equal(run("tar", ["-tf", join(out, "source.tar")]).includes("uncommitted.txt"), false);
    verify("--revision", "HEAD");
    assert.equal(manifest.version, 4);
    assert.equal(manifest.scope, "crosswind");
    assert.equal(
      Object.keys(manifest.files).some((name) => name.includes("tailpack")),
      false,
    );
    for (const flag of ["--tailpack", "--require-native", "--native-dir"])
      assert.throws(() => verify(flag), /Unknown option/);
    await save({ ...manifest, scope: "tailpack" });
    assert.throws(verify, /Expected a full Crosswind release/);
    await save(manifest);

    // An internally consistent manifest cannot substitute a different Git revision.
    run("git", [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "later",
    ]);
    await save({ ...manifest, commit: run("git", ["rev-parse", "HEAD"]).trim() });
    assert.throws(() => verify("--revision", "HEAD"), /Archived source revision mismatch/);
    const sourceTar = join(out, "source.tar");
    const source = await readFile(sourceTar);
    const edited = Buffer.from(source);
    const marker = edited.indexOf("export default 42;");
    assert.ok(marker > 1024);
    edited.write("export default 43;", marker);
    await writeFile(sourceTar, edited);
    await save({
      ...manifest,
      files: { ...manifest.files, "source.tar": createHash("sha256").update(edited).digest("hex") },
    });
    assert.throws(
      () => verify("--revision", manifest.commit),
      /differs from the selected revision/,
    );
    await writeFile(sourceTar, source);
    await save({ ...manifest, npmPublishOrder: [...manifest.npmPublishOrder].reverse() });
    assert.throws(verify, /Invalid npm publish order/);
    await save(manifest);

    await writeFile(join(out, "source", "unreviewed.txt"), "unexpected");
    assert.throws(verify, /Release tree differs/);
    await rm(join(out, "source", "unreviewed.txt"));
    await writeFile(join(out, "wordpress", "composer.json"), "modified");
    assert.throws(verify, /Release tree differs/);
    await cp(
      join(out, "source", "packages", "wordpress", "composer.json"),
      join(out, "wordpress", "composer.json"),
    );

    const extra = "artifacts/unreviewed.tar.gz";
    await writeFile(join(out, extra), "unexpected");
    assert.throws(verify, /Unlisted release artifact/);
    await save({
      ...manifest,
      files: {
        ...manifest.files,
        [extra]: createHash("sha256").update("unexpected").digest("hex"),
      },
    });
    assert.throws(verify, /Invalid source archive set/);
    await rm(join(out, extra));

    // Even a matching checksum cannot turn the wrong source tree into the release.
    for (const name of ["crosswind-wordpress.tar.gz"]) {
      const file = `artifacts/${name}`;
      const original = await readFile(join(out, file));
      const files = { ...manifest.files };
      delete files[file];
      await rm(join(out, file));
      await save({ ...manifest, files });
      assert.throws(verify, /Invalid source archive set/);
      await cp(join(out, app.archive), join(out, file));
      files[file] = files[app.archive];
      await save({ ...manifest, files });
      assert.throws(verify, /Release tree differs/);
      await writeFile(join(out, file), original);
    }
    await save(manifest);
    verify("--revision", manifest.commit);

    const original = await readFile(join(out, app.archive));
    await replacePackedMetadata(out, app.archive, (pkg) => {
      pkg.dependencies["@example/base"] = "workspace:*";
    });
    assert.throws(verify, /Incorrect packed metadata/);
    await replacePackedMetadata(out, app.archive, (pkg) => {
      pkg.name = "@example/other";
    });
    assert.throws(verify, /Incorrect packed metadata/);
    await writeFile(join(out, app.archive), original);
    await replacePackedMetadata(out, app.archive, (_, directory) =>
      writeFile(join(directory, "index.mjs"), "changed"),
    );
    assert.throws(verify, /Packed file changed/);
    await writeFile(join(out, app.archive), original);
    await save(manifest);
    await writeFile(join(out, app.archive), "modified");
    assert.throws(verify, /Release artifact changed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
