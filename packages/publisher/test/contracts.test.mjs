import assert from "node:assert/strict";
import test from "node:test";
import { parseLocalManifest } from "@crosswindcss/protocol";
import { validateManifest } from "@crosswindcss/publisher";
import { validateManifest as readManifest } from "@crosswindcss/publisher/manifest";

test("both legacy exports use the shared reader without adding a content revision", () => {
  assert.equal(validateManifest, parseLocalManifest);
  assert.equal(readManifest, parseLocalManifest);
  const old = {
    version: 1,
    site: "demo",
    release: "r1",
    hash: "a".repeat(64),
    bytes: 120,
    gzipBytes: 92,
    cssUrl: "https://cdn.example/style.css?v=1",
  };
  assert.equal(validateManifest(old), old);
  assert.ok(!Object.hasOwn(old, "contentRevision"));
  assert.throws(() => validateManifest(old, { site: "other" }), /site does not match/);
});
