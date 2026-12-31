import assert from "node:assert/strict";
import test from "node:test";
import { CloudError, validateManifest, validateRelease } from "@crosswindcss/cloud";

const options = { site: "demo", release: "r1", assetOrigin: "https://cdn.example" };
const manifest = {
  version: 1,
  site: "demo",
  release: "r1",
  generation: 2,
  publication: 1,
  publishedAt: 123,
  contentRevision: "content-2",
  hash: "a".repeat(64),
  bytes: 100,
  cssUrl: "https://cdn.example/a.css",
};

test("managed manifests accept missing compression stats and check each supplied size", () => {
  assert.equal(validateManifest(manifest, options), manifest);
  const measured = { ...manifest, gzipBytes: 40, brotliBytes: 31 };
  assert.equal(validateManifest(measured, options), measured);
  for (const field of ["gzipBytes", "brotliBytes"]) {
    for (const bad of [-1, "20", false, null, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => validateManifest({ ...manifest, [field]: bad }, options),
        (error) =>
          error instanceof CloudError && error.status === 502 && error.code === "INVALID_MANIFEST",
      );
    }
  }
});

test("managed delivery keeps its scope, byte limit and pinned asset origin", () => {
  for (const change of [
    { release: "r2" },
    { site: "other" },
    { bytes: 1024 * 1024 + 1 },
    { cssUrl: "https://other.example/a.css" },
    { cssUrl: "https://cdn.example/a.css?secret=1" },
  ])
    assert.throws(() => validateManifest({ ...manifest, ...change }, options), /INVALID_MANIFEST/);
  assert.throws(
    () => validateManifest(manifest, { ...options, site: undefined }),
    /INVALID_MANIFEST/,
  );
});

test("cloud accepts only prepared releases for the expected site", () => {
  const prepared = {
    version: 1,
    site: "demo",
    release: "r1",
    format: "crosswind-managed-release",
    architecture: "portable",
    executable: "exports.compile = () => ({css: 'a{}'})",
    compiler: { tailwind: "3.4.4", node: 24 },
    provenance: { lockfileSha256: "a".repeat(64) },
  };
  assert.equal(validateRelease(prepared, "demo"), prepared);
  for (const change of [
    { format: "crosswind-compiler" },
    { site: "other" },
    { release: "a".repeat(97) },
    { assets: { "assets/../file": "YQ==" } },
  ])
    assert.throws(
      () => validateRelease({ ...prepared, ...change }, "demo"),
      /UNSUPPORTED_RELEASE_PACKAGE/,
    );
});
