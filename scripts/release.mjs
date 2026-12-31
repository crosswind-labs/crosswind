#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

function npmArchive(file, names) {
  const contents = execFileSync("tar", ["-tzf", file], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)
    .sort();
  if (!isDeepStrictEqual(contents, names.map((name) => `package/${name}`).sort()))
    throw new Error(`Unexpected package contents in ${file}`);
  return (name) =>
    execFileSync("tar", ["-xOf", file, `package/${name}`], { maxBuffer: 32 * 1024 * 1024 });
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    revision: { type: "string" },
    output: { type: "string" },
  },
});
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 100 * 1024 * 1024 }).trim();
async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function treeDigest(root) {
  const entries = [];
  async function visit(directory, prefix = "") {
    for (const name of (await readdir(directory)).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const path = join(directory, name);
      const stat = await lstat(path);
      if (stat.isDirectory()) {
        entries.push(["directory", relative, stat.mode & 0o777]);
        await visit(path, relative);
      } else if (stat.isFile()) {
        entries.push(["file", relative, stat.mode & 0o777, await digest(path)]);
      } else if (stat.isSymbolicLink()) {
        entries.push(["symlink", relative, await readlink(path)]);
      } else throw new Error(`Unexpected release tree entry: ${relative}`);
    }
  }
  await visit(root);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}
const out = resolve(values.output ?? "");
const source = join(out, "source");
const artifacts = join(out, "artifacts");
const wordpress = join(out, "wordpress");
const wordpressSource = "crosswind-wordpress.tar.gz";
const revision = (ref) =>
  run("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
const archiveName = ({ name, version }) =>
  `artifacts/${name.replace(/^@/, "").replaceAll("/", "-")}-${version}.tgz`;

function exportSource(commit, output) {
  execFileSync("git", ["archive", "--format=tar", `--output=${output}`, commit], { cwd: root });
}

async function workspacePackages() {
  const packages = [];
  for (const name of (await readdir(join(source, "packages"))).sort()) {
    if (name === "wordpress") continue;
    const directory = join(source, "packages", name);
    const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    if (!pkg.private) packages.push({ pkg, directory });
  }
  return packages;
}

function dependencies(pkg) {
  return Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies });
}

function orderedPackages(packages) {
  const ordered = [];
  const remaining = new Map(packages.map(({ pkg }) => [pkg.name, pkg]));
  if (remaining.size !== packages.length) throw new Error("Duplicate workspace package name");
  while (remaining.size) {
    const ready = [...remaining.values()].filter(
      (pkg) => !dependencies(pkg).some((name) => remaining.has(name)),
    );
    if (!ready.length) throw new Error("Circular workspace release dependencies");
    for (const pkg of ready) {
      ordered.push(pkg);
      remaining.delete(pkg.name);
    }
  }
  return ordered;
}

function publishOrder(ordered) {
  return ordered.map((pkg) => ({
    name: pkg.name,
    version: pkg.version,
    archive: archiveName(pkg),
  }));
}

// The consumer sees the packed metadata. pnpm resolves workspace ranges at pack time.
async function checkWorkspaceArchives(packages) {
  const versions = new Map(packages.map(({ pkg }) => [pkg.name, pkg.version]));
  for (const { pkg, directory } of packages) {
    // Our public packages list literal files and directories, including licenses.
    const files = (await readdir(directory, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/"))
      .filter(
        (file) =>
          file === "package.json" ||
          pkg.files?.some((path) => file === path || file.startsWith(path + "/")),
      );
    const extract = npmArchive(join(out, archiveName(pkg)), files);
    const metadata = structuredClone(pkg);
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
    ]) {
      for (const [name, range] of Object.entries(pkg[field] ?? {})) {
        const workspace = /^workspace:([*^~])$/.exec(range);
        if (workspace && versions.has(name))
          metadata[field][name] = (workspace[1] === "*" ? "" : workspace[1]) + versions.get(name);
        if (/^(workspace|file|link|catalog):/.test(metadata[field][name]))
          throw new Error(`Unresolved local dependency in ${pkg.name}: ${name}`);
      }
    }
    if (!isDeepStrictEqual(JSON.parse(extract("package.json")), metadata))
      throw new Error(`Incorrect packed metadata for ${pkg.name}`);
    for (const file of files) {
      if (file !== "package.json" && !extract(file).equals(await readFile(join(directory, file))))
        throw new Error(`Packed file changed: ${pkg.name}/${file}`);
    }
  }
}

async function checkTrees(manifest) {
  const tar = join(out, "source.tar");
  const handle = await open(tar);
  try {
    const { buffer } = await handle.read(Buffer.alloc(1024));
    const commit = execFileSync("git", ["get-tar-commit-id"], {
      input: buffer,
      encoding: "utf8",
    }).trim();
    if (commit !== manifest.commit) throw new Error("Archived source revision mismatch");
  } finally {
    await handle.close();
  }

  const scratch = await mkdtemp(join(tmpdir(), "crosswind-verify-"));
  try {
    // A matching commit header alone does not bind the remaining bytes to that commit.
    if (values.revision) {
      const expected = join(scratch, "expected.tar");
      exportSource(manifest.commit, expected);
      if ((await digest(expected)) !== manifest.files["source.tar"])
        throw new Error("Source archive differs from the selected revision");
    }
    async function checkTree(file, name, directory, expected) {
      const extracted = join(scratch, name);
      await mkdir(extracted);
      execFileSync("tar", ["-xf", file, "-C", extracted]);
      const reviewed = await treeDigest(directory);
      if ((expected && reviewed !== expected) || (await treeDigest(extracted)) !== reviewed)
        throw new Error(`Release tree differs from its archive: ${name}`);
    }
    await checkTree(tar, "source", source, manifest.sourceTreeSha256);
    await checkTree(
      join(artifacts, wordpressSource),
      "wordpress",
      wordpress,
      manifest.wordpressTreeSha256,
    );
    if ((await treeDigest(join(source, "packages/wordpress"))) !== manifest.wordpressTreeSha256)
      throw new Error("WordPress release differs from the selected source");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (!values.output || positionals.length !== 1 || !["prepare", "verify"].includes(positionals[0])) {
  console.error(
    "Usage: node scripts/release.mjs prepare --revision <commit> --output <new-directory>\n       node scripts/release.mjs verify [--revision <commit>] --output <directory>",
  );
  process.exit(1);
}

if (positionals[0] === "prepare") {
  if (!values.revision) throw new Error("An explicit committed revision is required");
  const commit = revision(values.revision);
  // Exclusive creation prevents accidentally mixing releases or overwriting review evidence.
  await mkdir(out);
  await mkdir(source);
  await mkdir(artifacts);
  exportSource(commit, join(out, "source.tar"));
  execFileSync("tar", ["-xf", join(out, "source.tar"), "-C", source]);
  const packages = await workspacePackages();
  const ordered = orderedPackages(packages);
  // Pack from the exported tree so workspace dependency ranges match this revision.
  for (const pkg of ordered)
    run("pnpm", ["--filter", pkg.name, "pack", "--pack-destination", artifacts], source);
  await checkWorkspaceArchives(packages);
  // A subtree has no commit timestamp. Pin it and let Git set the archive
  // headers so local usernames, filesystem attributes and build times stay out.
  const wordpressArchive = join(artifacts, wordpressSource);
  const timestamp = run("git", ["show", "-s", "--format=%cI", commit]);
  run("git", [
    "archive",
    "--format=tar.gz",
    `--mtime=${timestamp}`,
    `--output=${wordpressArchive}`,
    `${commit}:packages/wordpress`,
  ]);
  await mkdir(wordpress);
  execFileSync("tar", ["-xf", wordpressArchive, "-C", wordpress]);
  const files = [
    "source.tar",
    ...(await readdir(artifacts)).sort().map((name) => `artifacts/${name}`),
  ];
  const npmPublishOrder = publishOrder(ordered);
  for (const pkg of npmPublishOrder)
    if (!files.includes(pkg.archive)) throw new Error(`Missing npm archive for ${pkg.name}`);
  const manifest = {
    version: 4,
    scope: "crosswind",
    wordpressTreeSha256: await treeDigest(wordpress),
    commit,
    npmPublishOrder,
    sourceTreeSha256: await treeDigest(source),
    files: Object.fromEntries(
      await Promise.all(files.map(async (file) => [file, await digest(join(out, file))])),
    ),
  };
  await writeFile(join(out, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
  });
  console.log(
    JSON.stringify({
      prepared: true,
      directory: out,
      commit,
      packages: packages.length,
    }),
  );
} else {
  const manifest = JSON.parse(await readFile(join(out, "release-manifest.json"), "utf8"));
  if (manifest.version !== 4 || manifest.scope !== "crosswind")
    throw new Error("Expected a full Crosswind release");
  if (
    !/^[a-f0-9]{64}$/.test(manifest.wordpressTreeSha256 ?? "") ||
    !/^[a-f0-9]{40}$/.test(manifest.commit) ||
    !/^[a-f0-9]{64}$/.test(manifest.sourceTreeSha256 ?? "") ||
    !manifest.files?.["source.tar"]
  )
    throw new Error("Invalid release manifest");
  if (values.revision && revision(values.revision) !== manifest.commit)
    throw new Error("Release revision mismatch");
  for (const [file, expected] of Object.entries(manifest.files)) {
    if (
      !/^(source\.tar|artifacts\/[A-Za-z0-9._-]+)$/.test(file) ||
      !/^[a-f0-9]{64}$/.test(expected)
    )
      throw new Error("Invalid release file entry");
    const path = join(out, file);
    if (!(await lstat(path)).isFile() || (await digest(path)) !== expected)
      throw new Error(`Release artifact changed: ${file}`);
  }
  const listed = Object.keys(manifest.files)
    .filter((file) => file.startsWith("artifacts/"))
    .sort();
  const actual = (await readdir(artifacts)).map((name) => `artifacts/${name}`).sort();
  if (!isDeepStrictEqual(actual, listed)) throw new Error("Unlisted release artifact");
  const sources = [wordpressSource];
  if (
    !isDeepStrictEqual(
      listed.filter((file) => !file.endsWith(".tgz")),
      sources.map((name) => `artifacts/${name}`),
    )
  )
    throw new Error("Invalid source archive set");
  await checkTrees(manifest);
  const packages = await workspacePackages();
  const ordered = orderedPackages(packages);
  const expectedOrder = publishOrder(ordered);
  if (
    !isDeepStrictEqual(manifest.npmPublishOrder, expectedOrder) ||
    !isDeepStrictEqual(
      listed.filter((file) => file.endsWith(".tgz")),
      expectedOrder.map((pkg) => pkg.archive).sort(),
    )
  )
    throw new Error("Invalid npm publish order");
  await checkWorkspaceArchives(packages);
  console.log(
    JSON.stringify({
      verified: true,
      commit: manifest.commit,
      files: Object.keys(manifest.files).length,
    }),
  );
}
