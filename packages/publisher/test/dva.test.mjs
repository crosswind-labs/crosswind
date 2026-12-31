import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  crosswindAssets,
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
