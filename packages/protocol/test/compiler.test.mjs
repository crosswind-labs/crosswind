import assert from "node:assert/strict";
import test from "node:test";
import {
  parseCompilerArtifact,
  parseCompilerInput,
  parsePreparedRelease,
} from "@crosswindcss/protocol";

const identity = { version: 1, site: "demo", release: "r1" };
const input = {
  ...identity,
  format: "crosswind-compiler",
  runtime: "exports.select = () => ({entries: []})",
  css: "@tailwind utilities;",
  compiler: { tailwind: "3.4.4" },
  catalog: { entries: { hero: { candidates: ["flex"] } } },
};
const release = {
  ...identity,
  format: "crosswind-managed-release",
  architecture: "portable",
  executable: "exports.compile = () => ({css: 'a{}'})",
  compiler: { tailwind: "3.4.4", node: 24 },
  provenance: { lockfileSha256: "a".repeat(64), source: "customer-ci" },
};

test("dispatch distinguishes unprepared, prepared and unknown artifacts", () => {
  assert.equal(parseCompilerArtifact(input), input);
  assert.equal(parseCompilerArtifact(release), release);
  assert.throws(() => parsePreparedRelease(input), /format/);
  assert.throws(() => parseCompilerInput(release), /format/);
  assert.throws(
    () => parseCompilerArtifact({ ...release, format: "unknown" }),
    /format/,
  );
  assert.throws(
    () => parseCompilerArtifact({ ...input, version: 2 }),
    /version/,
  );
});

test("old authoring input supports both minimal and measured packages", () => {
  assert.equal(parseCompilerInput(input), input);
  const measured = {
    ...input,
    mappings: {},
    baseEntries: ["hero"],
    baselineBytes: 100,
    baselineGzipBytes: 67,
  };
  assert.equal(parseCompilerInput(measured), measured);
  for (const change of [
    { release: "r/1" },
    { compiler: undefined },
    { runtime: "" },
    { css: 1 },
    { catalog: { schema_version: 2, entries: {} } },
    { baseEntries: ["missing"] },
    { mappings: [] },
    { baselineBytes: 1.1 },
    { baselineGzipBytes: -1 },
  ])
    assert.throws(
      () => parseCompilerInput({ ...input, ...change }),
      /compiler package/,
    );
  assert.throws(
    () => parseCompilerInput({ ...input, compiler: { tailwind: "4" } }),
    /version mismatch/,
  );
});

test("prepared releases check provenance, execution requirements and portable assets", () => {
  const assets = { "assets/fonts/a.woff2": "YQ==", "assets/empty.css": "" };
  const prepared = { ...release, assets };
  assert.equal(parsePreparedRelease(prepared), prepared);
  for (const change of [
    { compiler: { ...release.compiler, node: 23 } },
    { compiler: { ...release.compiler, tailwind: "4" } },
    { provenance: { lockfileSha256: "tampered" } },
    { executable: "" },
    { architecture: "native" },
    { assets: [] },
    { assets: { "assets/logo": "?" } },
    { assets: { "assets/logo": "!!!=" } },
    { assets: { "assets/logo": "YQ" } },
  ])
    assert.throws(
      () => parsePreparedRelease({ ...release, ...change }),
      /prepared release/,
    );
  for (const key of [
    "/assets/logo",
    "assets",
    "assets/",
    "outside",
    "assets/../logo",
    "assets/./logo",
    "assets//logo",
    "assets/\\logo",
    "assets/\0logo",
    "assets/C:logo",
  ])
    assert.throws(
      () => parsePreparedRelease({ ...release, assets: { [key]: "YQ==" } }),
      /assets/,
    );
});

test("only pinned v4 artifacts and explicit deterministic selection keys travel across both formats", () => {
  for (const artifact of [input, release]) {
    const pinned = {
      ...artifact,
      compiler: { ...artifact.compiler, tailwind: "4.3.5" },
      styleInputs: "blocks-and-candidates-v1",
    };
    assert.equal(parseCompilerArtifact(pinned), pinned);
    assert.throws(
      () => parseCompilerArtifact({ ...pinned, styleInputs: "title" }),
      /styleInputs/,
    );
    assert.throws(
      () =>
        parseCompilerArtifact({
          ...pinned,
          compiler: { ...pinned.compiler, tailwind: "4.3.6" },
        }),
      /version mismatch/,
    );
  }
  assert.throws(
    () =>
      parseCompilerInput({
        ...input,
        compiler: { ...input.compiler, stylesheets: {} },
      }),
    /CSS imports/,
  );
  assert.throws(
    () =>
      parseCompilerInput({
        ...input,
        compiler: { tailwind: "4.3.5", stylesheets: { file: false } },
      }),
    /stylesheets/,
  );
});
