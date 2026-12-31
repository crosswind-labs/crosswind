import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareFallback } from "../src/fallback.mjs";
import { fetchVerifiedCss } from "../src/verified-css.mjs";
import { createWordPressDelivery } from "../src/wordpress.mjs";

const scope = { org: "agency", site: "demo", environment: "staging" };
const release = "build-1";
const assetOrigin = "https://cdn.example";
const assetBase = "https://cms.example/app/uploads/crosswind-managed";
const css = ".hero{display:flex}";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const response = (value = css) =>
  new Response(value, {
    headers: { "content-type": "text/css; charset=utf-8" },
  });

function candidate(n, body = css) {
  const hash = digest(body);
  return {
    version: 1,
    site: scope.site,
    release,
    publication: n,
    generation: n,
    publishedAt: 100 + n,
    contentRevision: `managed-${n}`,
    hash,
    bytes: Buffer.byteLength(body),
    cssUrl: `${assetOrigin}/agency/demo/staging/${release}/${hash}.css`,
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "crosswind-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = { revision: "managed-1", manifest: null, assetBase };
  const posts = [];
  const delivery = createWordPressDelivery({
    scope: { ...scope, token: "PRIVATE" },
    release,
    assetOrigin,
    cmsUrl: "https://cms.example",
    notificationSecret: "PRIVATE".repeat(10),
    async fetch(url, options) {
      if (options.method === "POST") {
        state.manifest = JSON.parse(options.body);
        posts.push(state.manifest);
      }
      return Response.json({ ...state, secret: "PRIVATE" });
    },
  });
  const options = {
    root,
    delivery,
    pollMs: 1,
    readManifest: async () => ({ ...candidate(1), token: "PRIVATE" }),
    fetch: async () => response(),
  };
  return {
    root,
    options,
    state,
    posts,
    pointer: () => readFile(join(root, ".crosswind", "fallback.json"), "utf8"),
    asset: (result) => readFile(join(root, "public", result.href), "utf8"),
  };
}

test("waits for the matching revision and persists only public fields and verified bytes", async (t) => {
  const { root, options, state, posts, pointer, asset } = await fixture(t);
  state.revision = "managed-2";
  const current = candidate(2);
  let reads = 0;
  const result = await prepareFallback({
    ...options,
    async readManifest({ signal }) {
      assert.equal(signal.aborted, false);
      if (++reads === 1) throw Object.assign(new Error("Pending"), { status: 404 });
      return reads === 2 ? candidate(1) : { ...current, token: "PRIVATE" };
    },
    async fetch(url, init) {
      assert.equal(url, current.cssUrl);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(init.headers, undefined);
      assert.ok(init.signal);
      return response();
    },
  });
  assert.equal(reads, 3);
  assert.deepEqual(posts, [current]);
  assert.deepEqual(result, {
    version: 1,
    scope,
    release,
    revision: "managed-2",
    assetBase,
    manifest: current,
    href: `/crosswind-assets/${release}/${current.hash}.css`,
  });
  const output = await pointer();
  assert(!output.includes("PRIVATE"));
  assert.deepEqual(JSON.parse(output), result);
  assert.equal(await asset(result), css);
  assert.deepEqual(await readdir(join(root, "public")), ["crosswind-assets"]);
  assert.deepEqual(await readdir(join(root, ".crosswind")), ["fallback.json"]);
});

test("a second build preserves every old immutable URL, including after a title-only change", async (t) => {
  const { options, state, pointer, asset } = await fixture(t);
  const original = await prepareFallback(options);
  state.revision = "managed-2";
  const titleOnly = await prepareFallback({ ...options, readManifest: async () => candidate(2) });
  assert.equal(titleOnly.href, original.href);
  assert.notEqual(titleOnly.revision, original.revision);
  const updated = ".hero{display:grid}";
  state.revision = "managed-3";
  const newer = await prepareFallback({
    ...options,
    readManifest: async () => candidate(3, updated),
    fetch: async () => response(updated),
  });
  assert.notEqual(newer.href, original.href);
  assert.deepEqual(JSON.parse(await pointer()), newer);
  assert.equal(await asset(newer), updated);
  assert.equal(await asset(original), css);
});

test("rejects wrong status, redirect, MIME, size or hash without replacing the previous build", async (t) => {
  const { root, options, state, pointer, asset } = await fixture(t);
  const first = await prepareFallback(options);
  const original = await pointer();
  const next = ".hero{display:grid}";
  const current = candidate(2, next);
  state.revision = "managed-2";
  for (const invalid of [
    new Response(next, { status: 206, headers: { "content-type": "text/css" } }),
    Response.redirect("https://other.example/secret.css"),
    new Response(next, { headers: { "content-type": "text/plain" } }),
    new Response(next, { headers: { "content-type": "text/css-other" } }),
    new Response(next, { headers: { "content-type": "text/css; charset=UTF-8, text/html" } }),
    new Response(next, { headers: { "content-type": "text/css; bad=1" } }),
    response(next.slice(1)),
    response(next + "a"),
    response(next.replace("grid", "GRID")),
  ]) {
    await assert.rejects(
      prepareFallback({
        ...options,
        readManifest: async () => current,
        fetch: async () => invalid,
      }),
      /INVALID_CSS_RESPONSE|RESPONSE_TOO_LARGE|CSS_INTEGRITY_MISMATCH/,
    );
    assert.equal(await pointer(), original);
    assert.equal(await asset(first), css);
  }
  assert.deepEqual(await readdir(join(root, "public", "crosswind-assets", release)), [
    `${first.manifest.hash}.css`,
  ]);
});

test("a CMS edit, changed mirror or superseded publication during download cannot promote a stale pair", async (t) => {
  const { options, state, pointer } = await fixture(t);
  await prepareFallback(options);
  const first = await pointer();
  for (const change of [
    { revision: "managed-3" },
    { assetBase: "https://cms.example/wp-content/uploads/crosswind-managed" },
    { manifest: { ...candidate(2), publication: 3 } },
  ]) {
    Object.assign(state, { revision: "managed-2", manifest: candidate(2), assetBase });
    await assert.rejects(
      prepareFallback({
        ...options,
        readManifest: async () => candidate(2),
        fetch: async () => {
          Object.assign(state, change);
          return response();
        },
      }),
      /WORDPRESS_PUBLICATION_SUPERSEDED|WORDPRESS_MIRROR_CHANGED/,
    );
    assert.equal(await pointer(), first);
  }
});

test("a stale Cloud read cannot overwrite an existing newer WordPress publication", async (t) => {
  const { options, state, posts, pointer } = await fixture(t);
  state.manifest = { ...candidate(1), publication: 3 };
  await assert.rejects(prepareFallback(options), /WORDPRESS_PUBLICATION_SUPERSEDED/);
  assert.equal(posts.length, 0);
  await assert.rejects(pointer(), { code: "ENOENT" });
});

test("a failed, aborted or stalled manifest read keeps the old pointer", async (t) => {
  const { options, state, pointer, posts } = await fixture(t);
  await prepareFallback(options);
  const previous = await pointer();
  state.revision = "managed-2";
  await assert.rejects(prepareFallback({ ...options, timeoutMs: 15 }), /FALLBACK_TIMEOUT/);
  await assert.rejects(
    prepareFallback({
      ...options,
      readManifest: () => new Promise(() => {}),
      timeoutMs: 15,
    }),
    /FALLBACK_TIMEOUT/,
  );
  await assert.rejects(
    prepareFallback({
      ...options,
      readManifest: async () => {
        throw new Error("PRIVATE");
      },
    }),
    /FALLBACK_MANIFEST_UNAVAILABLE/,
  );
  await assert.rejects(
    prepareFallback({
      ...options,
      signal: AbortSignal.abort(new Error("stop")),
    }),
    /stop/,
  );
  assert.equal(posts.length, 1);
  assert.equal(await pointer(), previous);
});

test("the deployment pointer cannot follow a symlink into public", async (t) => {
  const { root, options } = await fixture(t);
  await mkdir(join(root, "public"));
  await symlink(join(root, "public"), join(root, ".crosswind"), "dir");
  await assert.rejects(prepareFallback(options), /UNSAFE_FALLBACK_DIRECTORY/);
  assert.deepEqual(await readdir(join(root, "public")), ["crosswind-assets"]);
});

test("same-origin downloads without a known length are capped and timed", async () => {
  const { cssUrl, hash } = candidate(1);
  assert.deepEqual(
    await fetchVerifiedCss(cssUrl, hash, { fetch: async () => response() }),
    Buffer.from(css),
  );
  assert.deepEqual(
    await fetchVerifiedCss(cssUrl, hash, {
      fetch: async () =>
        new Response(css, { headers: { "content-type": 'TEXT/CSS; charset="utf-8"' } }),
    }),
    Buffer.from(css),
  );
  await assert.rejects(
    fetchVerifiedCss(cssUrl, hash, {
      fetch: async () => response("x".repeat(1048577)),
    }),
    /RESPONSE_TOO_LARGE/,
  );
  await assert.rejects(
    fetchVerifiedCss(cssUrl, hash, {
      timeoutMs: 10,
      fetch: () => new Promise(() => {}),
    }),
    /CSS_DOWNLOAD_TIMEOUT/,
  );
  await assert.rejects(
    fetchVerifiedCss("https://secret@cdn.example/style.css", hash),
    /INVALID_CSS_URL/,
  );
});
