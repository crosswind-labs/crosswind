import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createAssetHandler } from "../src/assets.mjs";
import { managedCssPath } from "../src/wordpress.mjs";

const cmsUrl = "https://cms.example.test";
const assetBase = `${cmsUrl}/wp-content/uploads/crosswind-managed`;
const css = ".hero{padding:24px}";
const hash = createHash("sha256").update(css).digest("hex");
const path = managedCssPath("release-A", hash);
const request = (href = path, method = "GET") =>
  new Request(`https://example.test${href}`, {
    method,
    headers: { cookie: "preview=yes", authorization: "Bearer hidden" },
  });

test("old HTML can still request its precise file without sending cookies or making a manifest read", async () => {
  const calls = [];
  const asset = createAssetHandler({
    cmsUrl,
    assetBase,
    fetch: async (url, init) => {
      calls.push(url);
      assert.equal(init.credentials, "omit");
      assert.equal(init.headers, undefined);
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      return new Response(css, {
        headers: { "Content-Type": "text/css; charset=UTF-8", "Set-Cookie": "bad" },
      });
    },
  });
  for (const method of ["GET", "HEAD"]) {
    const response = await asset(request(path, method));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/css/);
    assert.equal(response.headers.get("content-length"), String(css.length));
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("cache-control"), /immutable/);
    assert.equal(await response.text(), method === "GET" ? css : "");
  }
  assert.deepEqual(calls, Array(2).fill(`${assetBase}/release-A/${hash}.css`));
});

test("only canonical, same-site mirror files are routable", async () => {
  for (const base of [
    assetBase + "/other",
    "https://other.example.test/wp-content/uploads/crosswind-managed",
  ])
    assert.throws(
      () => createAssetHandler({ cmsUrl, assetBase: base }),
      /INVALID_WORDPRESS_ASSET_BASE/,
    );
  let requests = 0;
  const asset = createAssetHandler({
    cmsUrl,
    assetBase,
    fetch: async () => {
      requests++;
    },
  });
  for (const href of [
    path + "?url=other",
    path + "/extra",
    path + ".map",
    path.replace("release-A", "%2f"),
    path.replace("release-A", "x".repeat(97)),
    path.replace(hash, "latest"),
    "/other" + path,
  ]) {
    const response = await asset(request(href));
    assert.equal(response.status, 404, href);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal((await asset(request(path, "POST"))).status, 405);
  assert.equal(requests, 0);
});

test("an unverified, unavailable or slow asset cannot poison the immutable cache", async () => {
  const headers = { "content-type": "text/css" };
  for (const fetch of [
    () => new Response("wrong CSS", { headers }),
    () => new Response(css, { headers: { "content-type": "text/html" } }),
    () => new Response(css, { headers, status: 206 }),
    () => new Response("Gone", { status: 404 }),
    () => new Response("a".repeat(1048577), { headers }),
    () => Response.redirect("https://other.example.test"),
    () => new Promise(() => {}),
  ]) {
    const asset = createAssetHandler({ cmsUrl, assetBase, fetch, timeoutMs: 30 });
    const response = await asset(request());
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("retry-after"), "5");
    assert.equal(await response.text(), "");
  }
});
