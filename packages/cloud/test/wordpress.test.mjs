import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import {
  createWordPressDelivery,
  managedCssPath,
  validateAssetBase,
  validateFallback,
} from "../src/wordpress.mjs";

const scope = { org: "agency", site: "demo", environment: "staging" };
const release = "r1";
const hash = "a".repeat(64);
const notificationSecret = "test-wordpress-delivery-secret-".repeat(2);
const cmsUrl = "https://cms.example/wp/demo";
const assetOrigin = "https://css.example";
const assetBase = `${cmsUrl}/wp-content/uploads/sites/7/crosswind-managed`;
const options = { scope, release, notificationSecret, cmsUrl, assetOrigin, siteId: 7 };
const manifest = {
  version: 1,
  site: "demo",
  release,
  generation: 3,
  publication: 4,
  publishedAt: 50,
  hash,
  bytes: 12,
  contentRevision: "managed-3",
  cssUrl: `${assetOrigin}/agency/demo/staging/r1/${hash}.css`,
};
const state = { revision: "managed-3", manifest, assetBase };
const returning = (value, extra = {}) =>
  createWordPressDelivery({
    ...options,
    ...extra,
    fetch: async () => Response.json(value),
  });

test("v1 GET and POST use the subsite path and only the derived WordPress token", async (t) => {
  const requests = [];
  let response;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, method: req.method, headers: req.headers, body });
    if (requests.length === 3) {
      res.writeHead(302, { location: "/do-not-follow" }).end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/app/uploads/sites/7/crosswind-managed`;
  const target = {
    ...options,
    cmsUrl: `${origin}/wp/demo/`,
    assetOrigin: origin,
    assetBase: base,
  };
  assert.throws(() => createWordPressDelivery(target), /INVALID_WORDPRESS_URL/);
  const delivery = createWordPressDelivery({ ...target, allowLocalHttp: true });
  const current = { ...manifest, cssUrl: manifest.cssUrl.replace(assetOrigin, origin) };
  response = { ...state, assetBase: base, manifest: null };
  assert.deepEqual(await delivery.read(), response);
  response = { ...response, manifest: current };
  assert.deepEqual(await delivery.publish({ ...current, apiToken: "PRIVATE" }), response);
  await assert.rejects(delivery.read(), /WORDPRESS_DELIVERY_FAILED/);

  assert.deepEqual(
    requests.map((record) => record.method),
    ["GET", "POST", "GET"],
  );
  const token = createHmac("sha256", notificationSecret)
    .update("crosswind-wordpress-delivery-v1")
    .digest("hex");
  for (const record of requests) {
    assert.equal(record.url, "/wp/demo/wp-json/crosswind/catalog/delivery/r1");
    assert.equal(record.headers["x-crosswind-token"], token);
    assert.equal(record.headers.authorization, undefined);
    assert.equal(record.headers.cookie, undefined);
  }
  assert.deepEqual(JSON.parse(requests[1].body), current);
  assert.equal(requests[1].headers["content-type"], "application/json");
  assert(!JSON.stringify(delivery).includes(notificationSecret));
});

test("mirror bases accept only the two upload roots at the CMS or enrolled subsite", () => {
  for (const prefix of [cmsUrl, "https://cms.example"])
    for (const folder of ["wp-content", "app"])
      for (const blog of ["", "/sites/7"]) {
        const base = `${prefix}/${folder}/uploads${blog}/crosswind-managed`;
        assert.equal(validateAssetBase(base, options), base);
      }
  for (const base of [
    "https://user:pass@cms.example/app/uploads/crosswind-managed",
    "https://other.example/app/uploads/crosswind-managed",
    "https://cms.example/other/app/uploads/crosswind-managed",
    "https://cms.example/wp/demo/../demo/app/uploads/crosswind-managed",
    "https://cms.example/wp/%64emo/app/uploads/crosswind-managed",
    "https://cms.example/wp/demo/app/uploads/sites/0/crosswind-managed",
    assetBase.replace("sites/7", "sites/8"),
    assetBase + "?",
    assetBase + "#part",
    assetBase + "/extra",
    assetBase.replace("uploads", "files"),
  ])
    assert.throws(() => validateAssetBase(base, options), /INVALID_WORDPRESS_ASSET_BASE/);
  assert.throws(
    () => createWordPressDelivery({ ...options, assetBase: "https://cdn.example" }),
    /ASSET_BASE/,
  );
});

test("a configured mirror pin applies to both reads and publication receipts", async () => {
  const moved = {
    ...state,
    assetBase: "https://cms.example/app/uploads/sites/7/crosswind-managed",
  };
  const delivery = returning(moved, { assetBase });
  await assert.rejects(delivery.read(), /WORDPRESS_MIRROR_CHANGED/);
  await assert.rejects(delivery.publish(manifest), /WORDPRESS_MIRROR_CHANGED/);
});

test("deployment metadata must describe one scoped, revision-matched immutable stylesheet", () => {
  const expected = { version: 1, scope, release, ...state, href: managedCssPath(release, hash) };
  assert.deepEqual(
    validateFallback(
      {
        ...expected,
        unknown: "PRIVATE",
        scope: { ...scope, token: "PRIVATE" },
        manifest: { ...manifest, extra: "PRIVATE" },
      },
      options,
    ),
    expected,
  );
  for (const change of [
    { version: 2 },
    { scope: null },
    { scope: { ...scope, site: "other" } },
    { scope: { ...scope, environment: "production" } },
    { scope: { ...scope, org: "other" } },
    { release: "r2" },
    { revision: "managed-5" },
    { manifest: null },
    { manifest: { ...manifest, contentRevision: "managed-4" } },
    { assetBase: "https://untrusted.example/app/uploads/crosswind-managed" },
    { href: "/crosswind-assets/latest.css" },
    { href: managedCssPath("r2", hash) },
    { href: managedCssPath(release, "b".repeat(64)) },
  ])
    assert.throws(() => validateFallback({ ...expected, ...change }, options));
});

test("bindings reject unsafe hosts and identifiers even in local mode", () => {
  for (const change of [
    { notificationSecret: "short" },
    { cmsUrl: "http://cms.example" },
    { cmsUrl: "https://secret@cms.example" },
    { cmsUrl: "https://cms.example/wp?query" },
    { cmsUrl: "http://localhost:8080" },
    { cmsUrl: "http://127.1" },
    { cmsUrl: "http://[::1]" },
    { assetOrigin: "https://css.example/another" },
    { assetOrigin: "http://cdn.example" },
    { release: "../another" },
    { scope: { ...scope, site: "bad/site" } },
    { siteId: -1 },
  ])
    assert.throws(() => createWordPressDelivery({ ...options, allowLocalHttp: true, ...change }));
  assert.equal(managedCssPath(release, hash), `/crosswind-assets/r1/${hash}.css`);
  assert.throws(() => managedCssPath("r/2", hash), /INVALID_RELEASE/);
  assert.throws(() => managedCssPath(release, "bad"), /INVALID_CSS_HASH/);
});

test("only a scoped and bounded Cloud manifest reaches WordPress", async () => {
  let sent = 0;
  const delivery = createWordPressDelivery({
    ...options,
    fetch: async () => {
      sent++;
      return Response.json(state);
    },
  });
  for (const change of [
    { site: "other" },
    { release: "r2" },
    { hash: "b".repeat(64) },
    { bytes: 0 },
    { bytes: 1048577 },
    { generation: -1 },
    { publication: 0 },
    { publishedAt: -1 },
    { gzipBytes: null },
    { brotliBytes: 1.5 },
    { contentRevision: "managed-0" },
    { contentRevision: "managed-9007199254740992" },
    { cssUrl: manifest.cssUrl.replace("/agency/", "/other/") },
    { cssUrl: manifest.cssUrl.replace("/staging/", "/production/") },
    { cssUrl: manifest.cssUrl.replace("css.example", "other.example") },
    { cssUrl: manifest.cssUrl + "?token=PRIVATE" },
  ])
    await assert.rejects(delivery.publish({ ...manifest, ...change }), /MANIFEST/);
  assert.equal(sent, 0);
});

test("GET may lag a save, but POST requires the exact current publication", async () => {
  const waiting = { ...state, revision: "managed-4" };
  assert.deepEqual(await returning(waiting).read(), waiting);
  await assert.rejects(returning(waiting).publish(manifest), /SUPERSEDED/);
  for (const change of [
    { publication: 5 },
    { generation: 4 },
    { publication: 2 },
    { bytes: 13 },
    { hash: "b".repeat(64), cssUrl: manifest.cssUrl.replace(hash, "b".repeat(64)) },
  ]) {
    const wrong = { ...state, manifest: { ...manifest, ...change } };
    await assert.rejects(returning(wrong).publish(manifest), /SUPERSEDED|MISMATCH/);
  }
  for (const change of [
    { manifest: null },
    { ok: false },
    { error: "PRIVATE" },
    { manifest: undefined },
    { revision: "managed-01" },
    { revision: "managed-9007199254740992" },
    { revision: "current" },
    { revision: 3 },
  ])
    await assert.rejects(returning({ ...state, ...change }).publish(manifest), /MISMATCH|INVALID_/);
});

test("requests bound body size and time, abort on demand and keep provider errors private", async () => {
  for (const response of [
    new Response("PRIVATE", { status: 500 }),
    new Response("PRIVATE"),
    new Response("x".repeat(8193)),
    new Response(null, { status: 204 }),
  ]) {
    const delivery = createWordPressDelivery({
      ...options,
      fetch: async (_, init) => {
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.equal(init.cache, "no-store");
        return response;
      },
    });
    await assert.rejects(delivery.read(), /WORDPRESS_DELIVERY_FAILED|RESPONSE_TOO_LARGE/);
  }
  const stalled = createWordPressDelivery({
    ...options,
    readTimeoutMs: 15,
    publishTimeoutMs: 15,
    fetch: () => new Promise(() => {}),
  });
  await assert.rejects(stalled.read(), /WORDPRESS_DELIVERY_TIMEOUT/);
  await assert.rejects(stalled.publish(manifest), /WORDPRESS_DELIVERY_TIMEOUT/);
  const controller = new AbortController();
  const read = stalled.read({ signal: controller.signal });
  controller.abort(new Error("stop"));
  await assert.rejects(read, /stop/);
});

test("public page transport pins the credential and validates mirror, revision and visibility", async () => {
  const page = {
    data: { title: "Public" },
    pageRevision: "title-3",
    styleRevision: state.revision,
    visibility: "public",
  };
  const input = { route: "/notes", locale: "en", variants: { theme: "day" } };
  const expected = { page, delivery: state };
  const delivery = createWordPressDelivery({
    ...options,
    fetch: async (url, init) => {
      assert.equal(url, cmsUrl + "/wp-json/crosswind/catalog/delivery/r1/page");
      assert.equal(init.method, "POST");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(
        init.headers["X-Crosswind-Token"],
        createHmac("sha256", notificationSecret)
          .update("crosswind-wordpress-delivery-v1")
          .digest("hex"),
      );
      assert.deepEqual(JSON.parse(init.body), input);
      return Response.json(expected);
    },
  });
  assert.deepEqual(await delivery.readPage(input), expected);
  await assert.rejects(delivery.readPage({ route: "/" + "a".repeat(8192) }), /PAGE_REQUEST_TOO_LARGE/);
  for (const invalid of [
    { ...expected, ok: false },
    { ...expected, error: "blocked" },
    { ...expected, page: { ...page, notFound: true } },
    { ...expected, page: { ...page, visibility: "restricted" } },
    { ...expected, page: { ...page, styleRevision: "managed-4" } },
    { ...expected, page: { ...page, pageRevision: "" } },
    { ...expected, delivery: { ...state, manifest: { ...manifest, release: "other" } } },
    { ...expected, delivery: { ...state, assetBase: "https://other.example" } },
  ])
    await assert.rejects(returning(invalid).readPage(input));
});

test("only a missing WordPress route can trigger the older read path", async () => {
  const read = (status, code) =>
    createWordPressDelivery({
      ...options,
      fetch: async () => Response.json({ code }, { status }),
    }).readPage({ route: "/gone" });
  assert.equal(await read(404, "rest_no_route"), undefined);
  assert.equal(await read(404, "crosswind_page_missing"), null);
  for (const status of [401, 403, 409, 503])
    await assert.rejects(read(status, "blocked"), /WORDPRESS_DELIVERY_FAILED/);
});
