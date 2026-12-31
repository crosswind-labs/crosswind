import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { CatalogPublication } from "../src/publication.mjs";
import fixtures from "./fixtures/stylesheet-links.json" with { type: "json" };

const page = "https://site.test/coast";
const origin = "https://assets.test";
const css = ".grid{display:grid}";
const hash = createHash("sha256").update(css).digest("hex");
const direct = origin + "/app/" + hash + ".css";
const path = "/crosswind-assets/r1/" + hash + ".css";
const mirror = new URL(path, page).href;
const manifest = {
  version: 1,
  site: "notes",
  release: "r1",
  contentRevision: "managed-5",
  bytes: Buffer.byteLength(css),
  hash,
  cssUrl: direct,
};
const link = (href) => `<link rel="stylesheet" href="${href}">`;
const render = (source) => source.replaceAll("$direct", direct).replaceAll("$mirror", path);

function probe(
  source,
  { contentType = "text/html", mirrorResponse, target = {}, changed = false } = {},
) {
  const calls = [];
  const adapter = new CatalogPublication({
    runtime: async () => ({
      repository: {
        environment: async () => ({
          id: "stage",
          enabled: true,
          project: "notes",
          frontend_url: page,
          credentials: { storage: { url: origin } },
        }),
        releases: async () => [
          {
            active: true,
            release: "r1",
            environment_id: "stage",
            frontend_urls: ["https://preview.test/api/crosswind"],
          },
        ],
      },
      platform: {
        source: () => ({
          snapshot: async () => ({
            contentRevision: changed && calls.length ? "managed-6" : manifest.contentRevision,
          }),
        }),
        manifests: () => ({ read: async () => manifest }),
      },
    }),
    async fetch(url, options) {
      calls.push(url);
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      if (url === page) return new Response(source, { headers: { "Content-Type": contentType } });
      assert.ok(url === direct || url === mirror, "no requests to addresses from arbitrary markup");
      if (url === mirror && mirrorResponse) return mirrorResponse;
      return new Response(css, { headers: { "Content-Type": "text/css" } });
    },
  });
  return {
    calls,
    verify: () =>
      adapter.verify({
        run: { agency_id: "studio" },
        config: { environmentId: "stage" },
        project: { id: "notes" },
        published: { manifests: [manifest] },
        target,
        signal: AbortSignal.timeout(5_000),
      }),
  };
}

test("a direct URL or exact mirror requires an active stylesheet in the parsed document", async () => {
  for (const source of [...fixtures.active, `<base href="${origin}/app/">${link(hash + ".css")}`]) {
    const { calls, verify } = probe(render(source));
    const { observed } = (await verify()).data;
    const mirrored = source.includes("$mirror");
    assert.equal(observed.href, mirrored ? mirror : direct);
    assert.deepEqual(calls, mirrored ? [direct, page, mirror] : [direct, page]);
    assert.equal(observed.content, "unverified");
    assert.equal(observed.pageRevision, undefined);
  }
  for (const source of [
    ...fixtures.inactive,
    link(path.replace("r1", "r2")),
    link(path + "?stale"),
    link(path.replace(hash, "1".repeat(64))),
  ]) {
    const { calls, verify } = probe(render(source));
    await assert.rejects(verify(), /did not link/, source);
    assert.deepEqual(calls, [direct, page]);
  }
});

test("the mirror itself must serve the expected CSS even when the origin also appears", async () => {
  for (const mirrorResponse of [
    new Response(css, { status: 404 }),
    new Response(css, { headers: { "Content-Type": "text/html" } }),
    new Response(css.toUpperCase(), { headers: { "Content-Type": "text/css" } }),
    new Response(css + " ", { headers: { "Content-Type": "text/css" } }),
  ]) {
    const { verify, calls } = probe(link(path) + link(direct), { mirrorResponse });
    await assert.rejects(verify(), /Published CSS|CSS delivery URL|Delivered CSS/);
    assert.deepEqual(calls, [direct, page, mirror]);
  }
});

test("unchanged CSS cannot qualify stale content and absent evidence is explicit", async () => {
  const target = { requirePageRevision: true };
  await assert.rejects(probe(link(path), { target }).verify(), /data-crosswind-revision/);
  for (const marker of [
    "<main data-crosswind-revision=managed-5></main>",
    "<main data-revision=managed-5></main>",
  ]) {
    const result = await probe(link(path) + marker, { target }).verify();
    assert.equal(result.data.observed.content, "current");
    assert.equal(result.data.observed.contentRevision, "managed-5");
    assert.equal(result.data.observed.pageRevision, undefined);
    await assert.rejects(
      probe(link(path) + marker.replace("managed-5", "managed-4")).verify(),
      /stale/,
    );
    await assert.rejects(
      probe(link(path) + marker + "<main data-crosswind-revision=managed-4></main>").verify(),
      /inconsistent/,
    );
  }
});

test("reject protected, oversized, foreign and non-HTML pages", async () => {
  for (const extra of [
    "<meta http-equiv=refresh content='0; url=/login'>",
    "<form action='/wp-login.php'></form>",
    "<input type=password>",
    "<h1><span>Sign</span> in</h1>",
  ])
    await assert.rejects(probe(link(path) + extra).verify(), /public frontend/);
  await assert.rejects(
    probe(link(path), { contentType: "text/plain" }).verify(),
    /public frontend/,
  );
  await assert.rejects(probe(link(path) + "x".repeat(1024 * 1024)).verify(), /1 MiB/);
  const { verify, calls } = probe(link(path), { target: { frontendUrl: "https://other.test/" } });
  await assert.rejects(verify(), /registered/);
  assert.deepEqual(calls, [direct]);
});

test("an intervening edit invalidates the observation even if the stylesheet matched", async () => {
  await assert.rejects(
    probe(link(path), { changed: true }).verify(),
    /changed during verification/,
  );
});

test("a page revision can advance independently of the published style revision", async () => {
  const target = { pageRevision: "title-3" };
  const html = link(path) + "<body data-crosswind-revision=managed-5>";
  for (const wrong of [
    "",
    "<main data-crosswind-page-revision=title-2>",
    "<template><main data-crosswind-page-revision=title-3></template>",
    "<main data-crosswind-page-revision=title-3></main><main data-crosswind-page-revision=title-2>",
  ])
    await assert.rejects(probe(html + wrong, { target }).verify(), /data-crosswind-page-revision/);
  const current = html + "<main data-crosswind-page-revision=title-3>";
  const { data } = await probe(current, { target }).verify();
  assert.equal(data.observed.contentRevision, "managed-5");
  assert.equal(data.observed.pageRevision, "title-3");
  assert.equal(data.observed.content, "current");
  assert.equal((await probe(current).verify()).data.observed.pageRevision, undefined);
});
