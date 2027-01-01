import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  crosswindAssets,
  prepareCrosswindPublication,
  verifyCrosswindStylesheet,
} from "../src/dva.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

test("crosswindAssets validates committed manifest identity and hash before returning asset pointer", async () => {
  const hash = "a".repeat(64);
  const prepare = crosswindAssets(
    async (event) => ({
      version: 1,
      site: event.site,
      release: event.release,
      contentRevision: event.revision,
      hash,
      cssUrl: "https://css.example.com/elmworth/rev-1.css",
    }),
    async () => true,
  );

  const assets = await prepare({
    site: "elmworth",
    release: "rel-1",
    revision: "rev-1",
  });
  assert.deepEqual(assets, {
    css: {
      url: "https://css.example.com/elmworth/rev-1.css",
      hash,
    },
  });

  const mismatched = crosswindAssets(
    async () => ({
      version: 1,
      site: "elmworth",
      release: "rel-1",
      contentRevision: "rev-old",
      hash,
      cssUrl: "https://css.example.com/elmworth/rev-old.css",
    }),
    async () => true,
  );

  await assert.rejects(
    () =>
      mismatched({
        site: "elmworth",
        release: "rel-1",
        revision: "rev-1",
      }),
    /Crosswind stylesheet is not ready/,
  );

  const badUrl = crosswindAssets(
    async (event) => ({
      version: 1,
      site: event.site,
      release: event.release,
      contentRevision: event.revision,
      hash,
      cssUrl: "https://css.example.com/rev-1.css#fragment",
    }),
    async () => true,
  );
  await assert.rejects(
    () => badUrl({ site: "elmworth", release: "rel-1", revision: "rev-1" }),
    /Crosswind stylesheet is not ready/,
  );
});

test("verifyCrosswindStylesheet checks allowed origins and SHA-256 bytes", async () => {
  const css = ".text-brand{color:#112233}";
  const hash = sha256(css);
  const verify = verifyCrosswindStylesheet({
    allowedOrigins: ["https://css.example.com"],
    fetch: async (url) => {
      assert.equal(String(url), "https://css.example.com/site/style.css");
      return new Response(css, { status: 200 });
    },
  });

  const manifest = {
    version: 1,
    site: "elmworth",
    release: "rel-1",
    contentRevision: "rev-1",
    hash,
    cssUrl: "https://css.example.com/site/style.css",
  };

  assert.equal(await verify(manifest), true);
  assert.equal(
    await verify({ ...manifest, hash: "0".repeat(64) }),
    false,
  );
  assert.equal(
    await verify({
      ...manifest,
      cssUrl: "https://evil.example.com/site/style.css",
    }),
    false,
  );
});

test("overlapping publications keep the verified manifest and CSS together", async () => {
  let resume;
  const wait = new Promise((resolve) => {
    resume = resolve;
  });
  let start;
  const started = new Promise((resolve) => {
    start = resolve;
  });
  const reads = [];
  const prepare = prepareCrosswindPublication({
    mode: "route",
    async readManifest({ site, release, revision }) {
      reads.push(revision);
      return {
        site,
        release,
        version: 1,
        contentRevision: revision,
        cssUrl: "https://css.example.com/" + revision + ".css",
        hash: sha256(revision),
      };
    },
    async verify(manifest) {
      if (manifest.contentRevision === "first") {
        start();
        await wait;
      }
      return true;
    },
    async prepareData(event, assets, manifest) {
      assert.equal(manifest.contentRevision, event.revision);
      assert.equal(assets.css.hash, manifest.hash);
      const image = { url: "https://example.com/image", hash: sha256("image") };
      return {
        data: manifest,
        routes: { "/": { data: "page", assets: { image } } },
      };
    },
  });
  const event = { site: "docs", release: "one", action: "publish" };
  const first = prepare({ ...event, revision: "first" });
  await started;
  const second = await prepare({ ...event, revision: "second" });
  resume();
  for (const result of [await first, second]) {
    assert.equal(result.routes["/"].assets.css.hash, sha256(result.revision));
    assert.equal(result.routes["/"].assets.image.hash, sha256("image"));
  }
  assert.deepEqual(reads, ["first", "second"]);
});

test("a route cannot substitute unverified CSS after preparation", async () => {
  const event = {
    site: "docs",
    release: "one",
    revision: "a",
    action: "publish",
  };
  const options = {
    readManifest: async () => ({
      ...event,
      version: 1,
      contentRevision: "a",
      cssUrl: "https://css.example.com/a.css",
      hash: sha256("a"),
    }),
    verify: async () => true,
    prepareData: async () => ({
      data: {},
      routes: {
        "/": { data: {}, assets: { css: { url: "other", hash: sha256("b") } } },
      },
    }),
  };
  for (const mode of ["snapshot", "route"]) {
    const prepare = prepareCrosswindPublication({ ...options, mode });
    await assert.rejects(prepare(event), /differs from the verified stylesheet/);
  }
});

test("a reused manifest cannot change an in-flight verification", async () => {
  const event = { site: "docs", release: "one", revision: "a", action: "publish" };
  const cached = {
    version: 1,
    site: event.site,
    release: event.release,
    contentRevision: "a",
    cssUrl: "https://css.example.com/a.css",
    hash: sha256("a"),
  };
  const prepare = prepareCrosswindPublication({
    readManifest: async () => cached,
    async verify() {
      cached.contentRevision = "b";
      cached.cssUrl = "https://css.example.com/b.css";
      cached.hash = sha256("b");
      return true;
    },
    async prepareData(_event, assets, manifest) {
      assert.equal(manifest.contentRevision, "a");
      assert.equal(assets.css.hash, sha256("a"));
      assert.throws(() => {
        assets.css.url = "other";
      }, TypeError);
      return { data: manifest, routes: { "/old": null, "/new": { data: true } } };
    },
  });
  const result = await prepare(event);
  assert.equal(result.routes["/old"], null);
  assert.equal(result.routes["/new"].assets.css.hash, sha256("a"));
  assert.equal(result.assets.css.url, "https://css.example.com/a.css");
  assert.equal(result.data.contentRevision, "a");
});
