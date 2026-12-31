import test from "node:test";
import assert from "node:assert/strict";
import { StyleCache, styleKey } from "../src/style-cache.mjs";

const artifact = {
  format: "crosswind-managed-release",
  styleInputs: "blocks-and-candidates-v1",
};
const env = { agency_id: "acme", id: "prod" };
const release = { release: "v1", artifact_hash: "abc" };
const doc = { id: "1", type: "page", blocks: ["hero"], candidates: ["grid"] };
const snapshot = {
  version: 1,
  siteId: 1,
  site: "notes",
  publishing: true,
  sourceSequence: 1,
  contentRevision: "a",
  documents: [doc],
};
const key = styleKey(artifact, release, env, snapshot);

test("only opted-in, fully prepared and scoped selections can reuse CSS", () => {
  assert.equal(styleKey({}, release, env, snapshot), undefined);
  assert.equal(
    styleKey({ format: artifact.format }, release, env, snapshot),
    undefined,
  );
  assert.equal(
    styleKey(artifact, release, env, { ...snapshot, publishing: false }),
    undefined,
  );
  assert.equal(
    styleKey(artifact, release, env, {
      ...snapshot,
      documents: [{ ...doc, variants: { hero: ["large"] } }],
    }),
    undefined,
  );
  assert.throws(() =>
    styleKey(artifact, release, env, { ...snapshot, documents: [{}] }),
  );
  assert.notDeepEqual(
    styleKey(artifact, release, { ...env, id: "preview" }, snapshot),
    key,
  );
  assert.notDeepEqual(
    styleKey(artifact, { ...release, artifact_hash: "xyz" }, env, snapshot),
    key,
  );
  assert.deepEqual(
    styleKey(artifact, release, env, { ...snapshot, contentRevision: "b" }),
    key,
  );
});

test("a custom compiler cannot replay document metadata on a later revision", () => {
  const cache = new StyleCache();
  const result = {
    css: ".grid{display:grid}",
    metadata: {
      selectedEntries: ["hero"],
      catalogEntries: 2,
      candidateCount: 1,
      buildMs: 42,
      baselineBytes: 300,
      baselineGzipBytes: 120,
    },
  };
  cache.remember(key, result);
  assert.deepEqual(cache.read(key), result);
  const next = { ...key, inputs: "next" };
  for (const custom of [
    { documentId: "old-document" },
    { pageRevision: "page-1" },
    { selectedEntries: [{ title: "old title" }] },
    { candidateCount: 1n },
  ]) {
    cache.remember(next, {
      ...result,
      metadata: { ...result.metadata, ...custom },
    });
    assert.equal(cache.read(next), undefined);
    assert.equal(cache.read(key), undefined);
  }
});

test("only the latest result per scope survives, within the byte budget", () => {
  const cache = new StyleCache(35);
  const result = { css: ".old{}" };
  const next = { ...key, inputs: "next" };
  cache.remember(key, result);
  cache.read(key).css = "changed";
  assert.deepEqual(cache.read(key), result);
  cache.remember(next, result);
  assert.equal(cache.read(key), undefined);
  cache.remember(key, { css: "a".repeat(128) });
  assert.equal(cache.read(key), undefined);
  assert.equal(cache.read(next), undefined);
  cache.remember(next, result);
  cache.remember({ scope: "other", inputs: "inputs" }, { css: "b".repeat(17) });
  assert.equal(cache.read(next), undefined);
});
