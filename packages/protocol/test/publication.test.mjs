import assert from "node:assert/strict";
import test from "node:test";
import {
  parseLocalManifest,
  parseManagedManifest,
  parseReceipt,
  parseRouteObservation,
} from "@crosswindcss/protocol";

const scope = { site: "demo", release: "r1" };
const stylesheet = {
  version: 1,
  ...scope,
  hash: "a".repeat(64),
  cssUrl: "https://cdn.example/a.css",
  bytes: 90,
};
const local = { ...stylesheet, gzipBytes: 76 };
const managed = {
  ...stylesheet,
  contentRevision: "v1",
  publication: 2,
  generation: 1,
  publishedAt: 125,
};

test("local manifests keep legacy metadata and never synthesize a revision", () => {
  const result = parseLocalManifest(local, scope);
  assert.equal(result, local);
  assert.ok(!Object.hasOwn(result, "contentRevision"));
  const published = {
    ...local,
    mode: "catalog",
    builtAt: new Date().toISOString(),
    count: 11,
  };
  assert.equal(parseLocalManifest(published).count, 11);
  assert.throws(() => parseLocalManifest(stylesheet), /gzipBytes/);
  assert.throws(
    () => parseLocalManifest({ ...local, contentRevision: 1 }),
    /contentRevision/,
  );
});

test("managed manifests require revision and ordering, compressed sizes are optional", () => {
  assert.equal(parseManagedManifest(managed, scope), managed);
  assert.throws(() => parseManagedManifest(local));
  for (const change of [
    { generation: 0 },
    { publication: -1 },
    { publishedAt: 1.1 },
    { contentRevision: "" },
    { gzipBytes: "7" },
    { brotliBytes: -1 },
    { cssUrl: "https://cdn.example/a.css?sig=private" },
  ])
    assert.throws(
      () => parseManagedManifest({ ...managed, ...change }),
      TypeError,
    );
});

test("both readers reject cross-site or cross-release pointers and malformed assets", () => {
  for (const [parse, value] of [
    [parseLocalManifest, local],
    [parseManagedManifest, managed],
  ]) {
    assert.throws(() => parse(value, { site: "other" }), /site/);
    assert.throws(() => parse(value, { release: "other" }), /release/);
    for (const change of [
      { version: 2 },
      { bytes: -1 },
      { bytes: Number.MAX_SAFE_INTEGER + 1 },
      { hash: "bad" },
      { cssUrl: "file:///a.css" },
      { cssUrl: "https://private@cdn.example/a.css" },
      { cssUrl: "https://cdn.example/a.css#fragment" },
      { cssUrl: "invalid" },
    ])
      assert.throws(() => parse({ ...value, ...change }), TypeError);
  }
});

test("a receipt verifies only its expected generation and receiver", () => {
  const target = {
    ...scope,
    generation: 3,
    environment: "production",
    receiver: "web",
  };
  const value = { version: 1, ...target, observedAt: 200, result: "verified" };
  assert.equal(parseReceipt(value, target), value);
  for (const change of [
    { generation: 4 },
    { environment: "staging" },
    { release: "r2" },
    { site: "other" },
    { receiver: "app" },
  ])
    assert.throws(
      () => parseReceipt(value, { ...target, ...change }),
      /expected target/,
    );
  assert.throws(() => parseReceipt({ ...value, observedAt: -1 }), /observedAt/);
  assert.throws(() => parseReceipt({ ...value, result: "ok" }), /result/);
  assert.throws(() => parseReceipt({ ...value, result: "failed" }), /code/);
});

test("a page observation expires after a changed route, stylesheet, revision or target", () => {
  const target = {
    ...scope,
    generation: 3,
    environment: "production",
    route: "/home",
    hash: stylesheet.hash,
    contentRevision: "v1",
    pageRevision: "page-4",
  };
  const value = {
    version: 1,
    ...target,
    result: "failed",
    code: "HTTP_ERROR",
    observedAt: 200,
  };
  assert.equal(parseRouteObservation(value, target), value);
  for (const change of [
    { route: "/about" },
    { contentRevision: "v2" },
    { pageRevision: "page-5" },
    { hash: "b".repeat(64) },
    { release: "r2" },
    { generation: 4 },
    { environment: "preview" },
  ])
    assert.throws(
      () => parseRouteObservation(value, { ...target, ...change }),
      /expected target/,
    );
});
