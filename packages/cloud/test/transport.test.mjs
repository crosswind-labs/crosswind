import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createFrontend, createPageHandlers, createTransport } from "@crosswindcss/cloud/frontend";

const scope = { org: "studio", site: "notes", environment: "test" };
const release = "r1";
const assetOrigin = "https://assets.example";
const cmsUrl = "https://cms.example/blog";
const hash = "a".repeat(64);
const secret = "s".repeat(48);
const host = { transport: "host", scope, release, assetOrigin, catalogToken: secret, cmsUrl };
const cloud = {
  scope,
  release,
  assetOrigin,
  apiUrl: "https://api.example",
  readToken: "read",
  notificationSecret: secret,
};
const manifest = {
  version: 1,
  release,
  hash,
  site: scope.site,
  bytes: 24,
  gzipBytes: 26,
  mode: "catalog",
  contentRevision: "managed-5",
  builtAt: "2026-09-03T12:01:10.812Z",
  cssUrl: assetOrigin + "/studio/notes/test/r1/" + hash + ".css",
};
const event = {
  version: 1,
  release,
  site: scope.site,
  hash,
  contentRevision: manifest.contentRevision,
};
const cloudEvent = {
  event: "crosswind.manifest.published",
  scope,
  manifest: { site: scope.site, release },
};
const managed = {
  version: 1,
  release,
  hash,
  site: scope.site,
  bytes: 24,
  gzipBytes: 26,
  contentRevision: "managed-5",
  generation: 5,
  cssUrl: manifest.cssUrl,
  publication: Date.parse(manifest.builtAt),
  publishedAt: Date.parse(manifest.builtAt),
};

function signed(data, { sender = "host", secretKey = secret, age = 0, extra = {} } = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const sig = createHmac("sha256", secretKey)
    .update(timestamp + "." + body)
    .digest("hex");
  const prefix = sender === "host" ? "x-class-catalog" : "x-crosswind";
  return new Request("https://web.example/api/crosswind", {
    method: "POST",
    headers: {
      [prefix + "-timestamp"]: timestamp,
      [prefix + "-signature"]: (sender === "cloud" ? "v1=" : "") + sig,
      ...extra,
    },
    body,
  });
}

test("the configured transport accepts only its signed protocol, even with a shared test secret", async () => {
  for (const [options, sender, payload] of [
    [host, "host", event],
    [cloud, "cloud", cloudEvent],
  ]) {
    const order = [];
    const client = createTransport({
      ...options,
      fetch: async (url, init) => {
        assert.equal(init.cache, "no-store");
        assert.equal(init.redirect, "error");
        if (sender === "host") {
          assert.equal(url, cmsUrl + "/wp-json/crosswind/catalog/manifest?release=r1");
          assert.deepEqual(init.headers, { "X-Crosswind-Token": secret });
        } else {
          assert.equal(
            url,
            cloud.apiUrl + "/v1/orgs/studio/sites/notes/environments/test/manifests/r1",
          );
          assert.equal(init.headers.authorization, "Bearer read");
        }
        order.push("read");
        return Response.json(
          sender === "host" ? { ...manifest, privateMetadata: "remove" } : managed,
        );
      },
      revalidate: async (value) => {
        assert.deepEqual(value, managed);
        order.push("apply");
      },
    });
    const wrong = sender === "host" ? signed(cloudEvent, { sender: "cloud" }) : signed(event);
    const rejected = await client.receive(wrong);
    assert.equal(rejected.status, 409);
    assert.match(await rejected.text(), new RegExp("expects " + sender));
    assert.deepEqual(order, []);
    const receipt = await client.receive(signed(payload, { sender }));
    assert.equal(receipt.status, 200);
    assert.equal((await receipt.json()).ok, true);
    assert.deepEqual(order, ["read", "apply"]);
  }
});

test("the simple frontend and page handlers also accept a generic Host content adapter", async () => {
  const { cmsUrl: _, ...options } = host;
  const generic = {
    ...options,
    catalogUrl: "https://content.example/api",
    fetch: async (url) => {
      assert.equal(url, "https://content.example/api/manifest?release=r1");
      return Response.json({ ...manifest, contentRevision: "custom" });
    },
  };
  const expected = { rel: "stylesheet", href: manifest.cssUrl };
  assert.deepEqual(await createFrontend(generic).stylesheet(), expected);
  const { load, handle } = createPageHandlers(generic);
  assert.deepEqual(await load(), { crosswind: expected });
  assert.equal(
    (await handle({ request: signed({ ...event, contentRevision: undefined }) })).status,
    200,
  );
});

test("Host catalog reads allow real selection metadata and enforce a 2 MiB response limit", async () => {
  const selectedEntries = Array.from(
    { length: 512 },
    (_, index) => `components/content/Hero${index}.tsx#Hero`,
  );
  const body = JSON.stringify({ ...manifest, selectedEntries });
  assert.ok(Buffer.byteLength(body) > 16_384);
  const { cmsUrl: _, ...base } = host;
  for (const options of [host, { ...base, catalogUrl: "https://content.example/api" }]) {
    let payload = body;
    const client = createTransport({ ...options, fetch: async () => new Response(payload) });
    const current = await client.readManifest();
    assert.equal(current.cssUrl, manifest.cssUrl);
    assert.deepEqual(current.selectedEntries, options.cmsUrl ? undefined : selectedEntries);
    assert.equal((await client.receive(signed(event))).status, 200);

    // Trailing JSON whitespace keeps the payload valid if the byte bound regresses.
    payload = body.padEnd(2 * 1024 * 1024 + 1);
    await assert.rejects(client.readManifest(), /RESPONSE_TOO_LARGE/);
    assert.equal((await client.receive(signed(event))).status, 503);
  }
});

test("bad bindings fail before a request with credentials", () => {
  for (const change of [
    { transport: "maybe" },
    { catalogToken: "short" },
    { catalogToken: undefined },
    { cmsUrl: undefined },
    { catalogUrl: "https://other.example" },
    { cmsUrl: "http://127.0.0.1" },
    { cmsUrl: "https://user:secret@cms.example" },
    { release: "../wrong" },
    { apiUrl: cloud.apiUrl },
    { readToken: "read" },
  ])
    assert.throws(() => createTransport({ ...host, ...change }));
  assert.throws(() => createTransport({ ...cloud, catalogToken: secret }), /transport to host/);
});

test("invalid Host notifications never read a manifest or revalidate a route", async () => {
  let reads = 0;
  const { receive } = createTransport({
    ...host,
    fetch: async () => {
      reads++;
      return Response.json(manifest);
    },
  });
  for (const [request, status] of [
    [new Request("https://web.example"), 405],
    [signed(event, { age: 360 }), 401],
    [signed(event, { secretKey: "other" }), 401],
    [signed(event, { extra: { "x-crosswind-signature": "also signed" } }), 409],
    [signed({ ...event, site: "different" }), 409],
    [signed({ ...event, release: "r2" }), 409],
    [signed({ ...event, version: 2 }), 400],
    [signed({ ...event, hash: "" }), 400],
    [signed({ ...event, ...cloudEvent }), 400],
    [signed("malformed"), 400],
    [signed("x".repeat(2_049)), 413],
  ])
    assert.equal((await receive(request)).status, status);
  assert.equal(reads, 0);
});

test("a retry with unchanged CSS cannot acknowledge a superseded content revision", async () => {
  let purges = 0;
  const { receive } = createTransport({
    ...host,
    fetch: async () => Response.json(manifest),
    revalidate: () => purges++,
  });
  assert.equal((await receive(signed({ ...event, contentRevision: "managed-4" }))).status, 409);
  assert.equal((await receive(signed({ ...event, hash: "b".repeat(64) }))).status, 409);
  assert.equal(purges, 0);
});

test("invalid catalog responses and failed revalidation never produce acknowledgements", async () => {
  for (const fetch of [
    async () => new Response(null, { status: 404 }),
    async () => new Response("invalid JSON"),
    ...[
      { release: "r2" },
      { site: "wrong" },
      { builtAt: "invalid" },
      { contentRevision: "managed-0" },
      { cssUrl: assetOrigin + "/wrong.css" },
      { cssUrl: "https://other.example/" + hash + ".css" },
    ].map((change) => async () => Response.json({ ...manifest, ...change })),
  ]) {
    const { readManifest, receive } = createTransport({ ...host, fetch });
    await assert.rejects(readManifest());
    assert.equal((await receive(signed(event))).status, 503);
  }
  const { receive } = createTransport({
    ...host,
    fetch: async () => Response.json(manifest),
    revalidate: () => {
      throw Error("private");
    },
  });
  const failed = await receive(signed(event));
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private/);
});
