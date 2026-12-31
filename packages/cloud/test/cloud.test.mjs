import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  CloudClient,
  receiveManagedNotification,
  serviceUrl,
  validateCandidateUrl,
} from "../src/index.mjs";
const scope = { org: "org", site: "site", environment: "staging" },
  secret = "s".repeat(48),
  now = Date.now();

test("candidate validation works without URL.parse on Node 22.0", (t) => {
  if (URL.parse)
    t.mock.method(URL, "parse", () => {
      throw new Error("URL.parse unavailable");
    });
  assert.equal(validateCandidateUrl("https://WWW.Example.com"), "https://www.example.com/");
  for (const value of [
    "https://[bad-host",
    "https://127.0.0.1/",
    "https://user:pass@example.com/",
    "https://www.example.com/?token=value",
    "https://www.example.com/" + "a".repeat(2048),
    new URL("https://www.example.com"),
  ])
    assert.throws(() => validateCandidateUrl(value), /INVALID_CANDIDATE_URL/);
});

test("retirement policy and cutover use scoped endpoints and validate the operation", async () => {
  const calls = [];
  const client = new CloudClient({ apiUrl: "https://api.example", token: "test", scope, fetch: async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return Response.json({ ok: true });
  } });
  await client.retirementPolicy();
  await client.configureRetirementPolicy({ keep: 1, primary: "v1", retained: [] });
  await client.cutover("v2", "begin", "op-1");
  assert.match(calls[0].url, /\/environments\/staging\/retirement-policy$/);
  assert.deepEqual(calls[1].body, { keep: 1, primary: "v1", retained: [] });
  assert.match(calls[2].url, /\/releases\/v2\/cutover\/begin$/);
  assert.deepEqual(calls[2].body, { operation: "op-1" });
  assert.throws(() => client.cutover("../other", "begin", "op-1"), /INVALID_CUTOVER/);
});
function signed(event, overrides = {}) {
  const body = JSON.stringify(event),
    timestamp = String(Math.floor(now / 1000));
  return new Request("https://web.example/api/crosswind", {
    method: "POST",
    body,
    headers: {
      "x-crosswind-timestamp": timestamp,
      "x-crosswind-signature": `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`,
      ...overrides,
    },
  });
}
test("signed connection check validates scope without reading a manifest or revalidating", async () => {
  const event = {
    version: 1,
    event: "crosswind.connection.check",
    scope,
    challenge: "a".repeat(48),
  };
  const options = {
    scope,
    secret,
    release: "release",
    now,
    readManifest() {
      throw new Error("must not read");
    },
    revalidate() {
      throw new Error("must not revalidate");
    },
  };
  const response = await receiveManagedNotification(signed(event), options);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    challenge: event.challenge,
  });
  assert.equal(
    (
      await receiveManagedNotification(
        signed({ ...event, scope: { ...scope, environment: "production" } }),
        options,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await receiveManagedNotification(
        signed(event, { "x-crosswind-signature": "v1=" + "0".repeat(64) }),
        options,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await receiveManagedNotification(signed(event), {
        ...options,
        now: now + 301000,
      })
    ).status,
    401,
  );
});
test("a receiver accepts the previous signing secret only during explicit rotation", async () => {
  const event = {
    version: 1,
    event: "crosswind.connection.check",
    scope,
    challenge: "a".repeat(48),
  };
  const options = {
    scope,
    secret: "n".repeat(48),
    release: "release",
    now,
    readManifest: async () => {
      throw new Error("not used");
    },
    revalidate: () => {
      throw new Error("not used");
    },
  };
  assert.equal(
    (await receiveManagedNotification(signed(event), options)).status,
    401,
  );
  assert.equal(
    (
      await receiveManagedNotification(signed(event), {
        ...options,
        previousSecret: secret,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await receiveManagedNotification(signed(event), {
        ...options,
        previousSecret: "short",
      })
    ).status,
    503,
  );
});
test("publication hints use authoritative manifest and reject other environments and releases", async () => {
  let applied;
  const current = {
    version: 1,
    site: "site",
    release: "release",
    generation: 2,
    publication: 2,
    publishedAt: now,
    bytes: 10,
    hash: "a".repeat(64),
    contentRevision: "revision",
    cssUrl: "https://css.example/style.css",
  };
  const options = {
    scope,
    secret,
    release: "release",
    now,
    readManifest: async () => current,
    assetOrigin: "https://css.example",
    revalidate: async (manifest) => {
      applied = manifest;
    },
  };
  const event = {
    event: "crosswind.manifest.published",
    scope,
    manifest: {
      site: "site",
      release: "release",
      generation: 1,
      cssUrl: "https://attacker.example",
    },
  };
  assert.equal(
    (await receiveManagedNotification(signed(event), options)).status,
    200,
  );
  assert.equal(applied, current);
  assert.equal(
    (
      await receiveManagedNotification(
        signed({ ...event, scope: { ...scope, org: "another" } }),
        options,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await receiveManagedNotification(
        signed({ ...event, manifest: { site: "site", release: "other" } }),
        options,
      )
    ).status,
    409,
  );
});
test("uploads never forward the API bearer credential to object storage", async () => {
  const calls = [];
  const client = new CloudClient({
    apiUrl: "https://api.example",
    scope,
    token: "PRIVATE_TOKEN",
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      return calls.length === 1
        ? Response.json({
            uploadId: "upload",
            url: "https://bucket.example/signed?signature=private",
            headers: { "content-type": "application/octet-stream" },
          })
        : new Response("", { status: 200 });
    },
  });
  assert.equal(await client.upload("snapshot", Buffer.from("{}")), "upload");
  assert.equal(calls[0].options.headers.authorization, "Bearer PRIVATE_TOKEN");
  assert.equal(calls[1].options.headers.authorization, undefined);
  assert.equal(calls[1].options.redirect, "error");
});
test("credential providers are resolved per request and do not expose provider errors", async () => {
  const seen = [];
  let token = "first";
  const client = new CloudClient({
    apiUrl: "https://api.example",
    token: async () => token,
    fetch: async (_url, options) => {
      seen.push(options.headers.authorization);
      return Response.json({ ok: true });
    },
  });
  await client.request("/v1/check");
  token = "second";
  await client.request("/v1/check");
  assert.deepEqual(seen, ["Bearer first", "Bearer second"]);
  client.token = () => { throw new Error("private provider error"); };
  await assert.rejects(client.request("/v1/check"), (error) =>
    error.code === "TOKEN_PROVIDER_FAILED" && !error.message.includes("private"),
  );
  client.token = () => "bad\r\ntoken";
  await assert.rejects(client.request("/v1/check"), /INVALID_TOKEN_PROVIDER/);
  assert.equal(seen.length, 2);
});
test("client rejects unsafe service origins and untrusted manifest origins", async () => {
  for (const url of [
    "http://api.example",
    "https://user:password@api.example",
    "https://api.example?token=value",
  ])
    assert.throws(() => serviceUrl(url));
  const client = new CloudClient({
    apiUrl: "https://api.example",
    scope,
    token: "server-token",
    fetch: async () =>
      Response.json({
        version: 1,
        site: "site",
        release: "release",
        publication: 1,
        generation: 1,
        publishedAt: 1000,
        bytes: 10,
        hash: "a".repeat(64),
        cssUrl: "https://attacker.example/stylesheet.css",
        contentRevision: "revision",
      }),
  });
  await assert.rejects(
    client.manifest("release", "https://css.example"),
    /INVALID_MANIFEST/,
  );
  await assert.rejects(client.request("/v1/../secret"), /INVALID_API_PATH/);
});
test("publishing reuses an exact release, falls back to an ordinary ticket and preserves activation", async () => {
  const bytes = Buffer.from(
    JSON.stringify({
      version: 1,
      format: "crosswind-managed-release",
      site: scope.site,
      release: "v1",
      executable: "exports.compile=()=>({css:'a{}'})",
      architecture: "portable",
      compiler: { tailwind: "3.4.4", node: 24 },
      provenance: { lockfileSha256: "a".repeat(64) },
    }),
  );
  let mode = "legacy";
  const calls = [];
  const client = new CloudClient({
    apiUrl: "https://api.example",
    scope,
    token: "test",
    fetch: async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(path.split("/").at(-1));
      if (path.endsWith("/uploads")) {
        const { release, sha256, bytes: length } = JSON.parse(options.body);
        assert.equal(release, "v1");
        assert.equal(length, bytes.length);
        assert.match(sha256, /^[a-f0-9]{64}$/);
        return Response.json(
          mode === "legacy"
            ? {
                url: "https://store.example/object",
                uploadId: "ticket",
                headers: {},
              }
            : {
                registered: true,
                release,
                sha256: mode === "mismatch" ? "" : sha256,
                bytes: length,
              },
        );
      }
      if (path === "/object") {
        assert.equal(options.method, "PUT");
        assert.equal(options.headers.authorization, undefined);
        assert.deepEqual(options.body, bytes);
        return new Response(null);
      }
      if (path.endsWith("/activate")) return Response.json({ jobs: ["job"] });
      assert.ok(path.endsWith("/releases"));
      assert.deepEqual(JSON.parse(options.body), { uploadId: "ticket" });
      return Response.json({ release: "v1" });
    },
  });
  assert.deepEqual(await client.publishRelease(bytes), {
    release: "v1",
    registered: true,
  });
  assert.deepEqual(calls.splice(0), ["uploads", "object", "releases"]);
  mode = "registered";
  assert.deepEqual(await client.publishRelease(bytes, { activate: true }), {
    release: "v1",
    registered: true,
    activation: { jobs: ["job"] },
  });
  assert.deepEqual(calls.splice(0), ["uploads", "activate"]);
  mode = "mismatch";
  await assert.rejects(client.publishRelease(bytes, { activate: true }), {
    code: "INVALID_UPLOAD_RESPONSE",
  });
  assert.deepEqual(calls, ["uploads"]);
});
test("JSON failures expose only a stable API error, not an upstream body", async () => {
  const client = new CloudClient({
    apiUrl: "https://api.example",
    fetch: async () => new Response("provider secret error", { status: 500 }),
  });
  await assert.rejects(
    client.request("/v1/me"),
    (error) =>
      error.code === "INVALID_API_RESPONSE" &&
      !error.message.includes("provider secret"),
  );
});
