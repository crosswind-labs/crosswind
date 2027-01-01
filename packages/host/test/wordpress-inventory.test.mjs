import assert from "node:assert/strict";
import test from "node:test";
import { HttpContentSource, Platform } from "../src/index.mjs";

const environment = {
  id: "demo",
  agency_id: "team",
  project: "demo",
  site_id: "7",
  content_url: "https://cms.example/catalog",
  credentials: { token: "secret", wordpressInventory: true },
};
const cursor = (n) => "a".repeat(64) + "." + n;
const doc = (id, name = "grid") => ({ id, type: "page", blocks: [name] });
const snapshot = (n, documents = [doc(1), doc(3)]) => ({
  version: 1,
  siteId: 7,
  site: "demo",
  publishing: true,
  sourceSequence: n,
  contentRevision: "inventory-" + n,
  documents,
});
const patch = (from, to, docs, removed = []) => ({
  format: "crosswind-wordpress-delta-v1",
  base: cursor(from),
  snapshot: snapshot(to, docs),
  removed,
});
function response(data, n, extra = {}) {
  const headers = n ? { "X-Crosswind-Inventory": cursor(n), ...extra } : {};
  return Response.json(data, { headers });
}

function fixture(...replies) {
  const requests = [];
  const fetch = async (_, { headers }) => {
    requests.push(headers);
    const reply = replies.shift();
    assert(reply, "unexpected extra request");
    return reply;
  };
  const source = new Platform({ fetch }).source;
  return {
    requests,
    source,
    read: (env = environment) => source(env).snapshot(),
  };
}

test("Host joins post updates, inserts and removals with fresh metadata in numeric order", async () => {
  for (const id of [String, Number]) {
    const a = doc(id(1)), b = doc(id(3)), c = doc(id(2)), d = doc(id(10));
    const edit = { ...doc(id(3), "block"), variants: { theme: ["dark"] } };
    const delta = patch(1, 5, [c, edit, d], [1]);
    delta.snapshot.uploads = { url: "https://example.test/new" };
    const f = fixture(
      response(snapshot(1, [a, b]), 1),
      response(delta, 5),
      response(patch(5, 6, [], [3]), 6),
      response(patch(6, 7, [a]), 7),
    );
    const first = await f.read();
    first.documents[1].blocks.push("mutation");
    const second = await f.read();
    assert.deepEqual(second, { ...snapshot(5, [c, edit, d]), uploads: delta.snapshot.uploads });
    second.documents[0].blocks.length = 0;
    assert.deepEqual(await f.read(), snapshot(6, [c, d]));
    assert.deepEqual(await f.read(), snapshot(7, [a, c, d]));
    assert.deepEqual(f.requests.map(h => h["X-Crosswind-Base"]), [undefined, cursor(1), cursor(5), cursor(6)]);
    assert(f.requests.every(h => h["X-Crosswind-Inventory"] === "wordpress-v1" && h["X-Crosswind-Token"] === "secret"));
  }
});

test("opt-in is per environment and an unnegotiated response drops the previous base", async () => {
  const f = fixture(response(snapshot(1), 1), response(snapshot(2)), response(snapshot(3)), response(snapshot(4)));
  await f.read();
  await f.read({ ...environment, credentials: { token: "secret" } });
  assert(!("X-Crosswind-Inventory" in f.requests[1]));
  assert(!("X-Crosswind-Base" in f.requests[1]));
  assert.deepEqual(await f.read(), snapshot(3));
  assert.equal(f.requests[2]["X-Crosswind-Base"], cursor(1));
  await f.read();
  assert(!("X-Crosswind-Base" in f.requests[3]));
});

test("the inventory base cannot cross tenants, endpoints, credentials or worker restarts", async () => {
  const f = fixture(...Array.from({ length: 6 }, () => response(snapshot(1), 1)));
  for (const change of [
    {}, { id: "other" }, { agency_id: "two" }, { content_url: "https://other.test/catalog" },
    { credentials: { ...environment.credentials, token: "rotated" } },
    { credentials: { ...environment.credentials, contentHeaders: { "X-Locale": "fr" } } },
  ]) await f.read({ ...environment, ...change });
  assert(f.requests.every(h => !("X-Crosswind-Base" in h)));
  await assert.rejects(fixture(response(patch(1, 2, [doc(2)]), 2)).read(), /without a base/);
});

test("invalid patches trigger one complete read, without inheriting any old documents", async () => {
  for (const invalid of [
    { ...patch(1, 2, [doc(2)]), base: cursor(7) },
    patch(1, 2, [doc(1), doc(2)]),
    patch(1, 3, [doc(2), doc(2)]),
    patch(1, 3, [doc(2)], [2]),
    patch(1, 3, [], [1, 1]),
    patch(1, 2, [doc("1")]),
    patch(1, 2, [doc("01")]),
    patch(1, 2, [doc(0)]),
    patch(1, 2, [], ["1"]),
    patch(1, 2, []),
    patch(1, 66, [doc(2)]),
    patch(1, 1, [doc(2)]),
    { ...patch(1, 2, []), snapshot: { ...snapshot(2, [doc(2)]), siteId: 8 } },
  ]) {
    const f = fixture(response(snapshot(1), 1), response(invalid, invalid.snapshot.sourceSequence), response(snapshot(67, [doc(9)]), 67));
    await f.read();
    assert.deepEqual(await f.read(), snapshot(67, [doc(9)]));
    assert.equal(f.requests.length, 3);
    assert(!("X-Crosswind-Base" in f.requests[2]));
  }
});

test("schema and cursor changes require a fresh base and broken recovery fails closed", async () => {
  const change = patch(1, 2, [doc(1)]);
  for (const invalid of [
    response(change, 2, { "X-Crosswind-Documents": "styles-v1" }),
    response(change, 2, { "X-Crosswind-Inventory": "b".repeat(64) + ".2" }),
    response(change, 3),
    response(change),
  ]) {
    const f = fixture(response(snapshot(1), 1), invalid, response(change, 2));
    await f.read();
    await assert.rejects(f.read(), /without a base/);
    assert.equal(f.requests.length, 3);
  }
});

test("bad full responses, failed HTTP reads and cancelled requests never supply a partial snapshot", async () => {
  for (const invalid of [
    response(snapshot(1, [doc(2), doc(1)]), 1),
    response({ ...snapshot(1), site: "wrong" }, 1),
    response(snapshot(1), 2),
    response({ ...snapshot(1), contentRevision: "inventory-3" }, 1),
    new Response(null, { status: 403 }),
  ]) {
    const f = fixture(invalid);
    await assert.rejects(f.read());
    assert.equal(f.requests.length, 1);
  }
  const controller = new AbortController();
  const source = new HttpContentSource(environment, {
    fetch: async () => { controller.abort(); return response(snapshot(1), 1); },
  });
  await assert.rejects(source.snapshot({ signal: controller.signal }), { name: "AbortError" });
});

test("size limits apply to both the wire response and the reconstructed inventory", async () => {
  const big = "x".repeat(2 * 1024 * 1024);
  const f = fixture(response(snapshot(1, [doc(1, big)]), 1), response(patch(1, 2, [doc(2, big)]), 2));
  await f.read();
  await assert.rejects(f.read(), /Reconstructed/);
  await assert.rejects(fixture(response(snapshot(1, [doc(1, big + big)]), 1)).read(), /4 MiB/);
});

test("a full recovery cannot roll the same inventory scope backwards", async () => {
  const change = patch(3, 4, [doc(1)]);
  change.snapshot.contentRevision = "managed-4";
  const f = fixture(response(snapshot(3), 3), response(change, 4), response(snapshot(2), 2));
  await f.read();
  await assert.rejects(f.read(), /went backwards/);
  assert.equal(f.requests.length, 3);
  assert(!("X-Crosswind-Base" in f.requests[2]));
});

test("unknown inventory formats and malformed JSON fail without leaking content", async () => {
  await assert.rejects(fixture(response({ ...snapshot(1), format: "unknown" }, 1)).read(), /format/);
  await assert.rejects(fixture(response(snapshot(1), 1, { "X-Crosswind-Documents": "v2" })).read(), /cursor/);
  for (const body of ["private content", Uint8Array.of(255)]) {
    await assert.rejects(fixture(new Response(body)).read(), { message: "Invalid WordPress inventory JSON." });
  }
});

test("eviction requests a full read for the least recently updated scope", async () => {
  const f = fixture(...Array.from({ length: 34 }, () => response(snapshot(1), 1)));
  await f.read();
  for (let i = 0; i < 32; i++) await f.read({ ...environment, id: String(i) });
  await f.read();
  assert(!("X-Crosswind-Base" in f.requests.at(-1)));
});
