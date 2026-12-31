import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
const scope = { org: "org", site: "site", environment: "staging" };
const secret = "new".repeat(12),
  previous = "old".repeat(12);
const manifest = {
  version: 1,
  site: "site",
  release: "r1",
  publication: 1,
  generation: 1,
  publishedAt: 1234,
  hash: "0".repeat(64),
  bytes: 60,
  gzipBytes: 40,
  contentRevision: "cms-1",
  cssUrl: "https://css.example/real.css",
};
const link = { rel: "stylesheet", href: manifest.cssUrl };
function signed(value, key = secret) {
  const body = JSON.stringify(value, null, 2),
    timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");
  return new Request("https://site.example/hook", {
    method: "POST",
    body,
    headers: {
      "x-crosswind-timestamp": timestamp,
      "x-crosswind-signature": `v1=${signature}`,
    },
  });
}

export function testFrontend(framework, setup) {
  test(`${framework} renders the verified link and authenticates the native receiver`, async () => {
    let reads = 0,
      current = manifest;
    const purged = [];
    const { read, post } = setup({
      apiUrl: "https://crosswind.example",
      scope,
      release: "r1",
      assetOrigin: "https://css.example",
      readToken: () => "read",
      notificationSecret: secret,
      previousNotificationSecret: previous,
      fetch: (url, init) => {
        assert.equal(
          String(url),
          "https://crosswind.example/v1/orgs/org/sites/site/environments/staging/manifests/r1",
        );
        assert.equal(init.headers.authorization, "Bearer read");
        assert.equal(init.cache, "no-store");
        reads++;
        return Response.json(current);
      },
      revalidate: (value) => {
        purged.push(value.cssUrl);
      },
    });
    const challenge = {
      version: 1,
      event: "crosswind.connection.check",
      scope,
      challenge: "a".repeat(48),
    };
    const publication = {
      event: "crosswind.manifest.published",
      scope,
      manifest: { ...manifest, cssUrl: "https://ignored.example" },
    };
    assert.deepEqual(await (await post(signed(challenge, previous))).json(), {
      ok: true,
      challenge: challenge.challenge,
    });
    assert.equal((await post(signed(challenge, "wrong"))).status, 401);
    assert.equal(
      (await post(signed({ ...publication, scope: { ...scope, site: "another" } }))).status,
      409,
    );
    assert.equal((await post(new Request("https://site.example/hook"))).status, 405);
    assert.equal(reads, 0);
    assert.deepEqual(await read(), link);
    current = { ...manifest, generation: 2, cssUrl: "https://css.example/next.css" };
    assert.equal((await post(signed(publication))).status, 200);
    assert.deepEqual(purged, [current.cssUrl]);
    assert.deepEqual(await read(), { ...link, href: current.cssUrl });
    current = { ...manifest, cssUrl: "https://other.example/wrong.css" };
    assert.equal((await post(signed(publication))).status, 503);
    assert.equal(purged.length, 1);
  });
}
