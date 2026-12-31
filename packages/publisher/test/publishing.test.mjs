import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import {
  Storage,
  FilesystemDisk,
  R2Disk,
  S3Disk,
  StylePublisher,
  HttpManifestStore,
  RevalidationWebhook,
  ReleaseMismatchError,
  verifyWebhook,
  validateManifest,
} from "../src/index.mjs";

test("a frontend serving another release reports a typed mismatch", async () => {
  const respond = (status, body) => async () =>
    new Response(JSON.stringify(body), { status });
  const manifest = { site: "demo", release: "r2", hash: "a".repeat(64) };
  const webhook = (fetch) =>
    RevalidationWebhook.make({ url: "https://site.test/api/crosswind", secret: "s", fetch });
  await assert.rejects(
    webhook(respond(409, { ok: false, error: "CSS release mismatch" })).notify(manifest),
    (error) => error instanceof ReleaseMismatchError && error.release === "r2",
  );
  await assert.rejects(
    webhook(async () => new Response(null, { status: 404 })).notify(manifest),
    ReleaseMismatchError,
  );
  await assert.rejects(
    webhook(async () => new Response(null, { status: 405 })).notify(manifest),
    ReleaseMismatchError,
  );
  await assert.rejects(
    webhook(respond(409, { ok: false, error: "Manifest is not current" })).notify(manifest),
    (error) => !(error instanceof ReleaseMismatchError),
  );
  await webhook(respond(200, { ok: true })).notify(manifest);
  for (const [status, retryable] of [[403, false], [429, true], [503, true]]) {
    await assert.rejects(webhook(respond(status, { ok: false })).notify(manifest), { retryable });
  }
  const stop = new AbortController();
  const receiver = webhook(async (_url, { signal }) => {
    stop.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(receiver.notify(manifest, { signal: stop.signal }), { name: "AbortError" });
});

test("local publication is atomic, scoped and rejects traversal", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "css-publisher-"));
  try {
    const disk = FilesystemDisk.make({
      root,
      url: "https://assets.example.test/css",
    });
    const manifests = [];
    const publisher = StylePublisher.make()
      .disk(disk)
      .scope({ site: "example", release: "build-1" })
      .manifests({
        async write(manifest) {
          assert.equal(
            (
              await disk.get(`styles/example/build-1/${manifest.hash}.css`)
            ).toString(),
            ".grid{display:grid}",
          );
          manifests.push(manifest);
        },
      });
    const result = await publisher.publish(".grid{display:grid}", {
      hash: "cannot-override",
      site: "other",
    });
    assert.equal(result.site, "example");
    assert.equal(manifests.length, 1);
    assert.equal(
      result.cssUrl,
      `https://assets.example.test/css/styles/example/build-1/${result.hash}.css`,
    );
    assert.throws(() => publisher.prefix("other"), /reconfigured/);
    assert.throws(
      () => validateManifest(result, { release: "build-2" }),
      /release/,
    );
    for (const key of [
      "../secret",
      "/absolute",
      "a/../b",
      "a//b",
      "a/%2e%2e/b",
      "a\\b",
    ])
      await assert.rejects(disk.put(key, "x"), /relative paths/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("failed uploads never advance the pointer or notify; the next build recovers", async () => {
  const events = [];
  let fail = true;
  const publisher = StylePublisher.make()
    .scope({ site: "example", release: "build-1" })
    .disk({
      async put(key) {
        events.push("upload");
        if (fail) throw new Error("offline");
        return { key, url: `https://assets.test/${key}` };
      },
    })
    .manifests({
      async write() {
        events.push("manifest");
      },
    })
    .afterPublish(async () => {
      events.push("notify");
    });
  await assert.rejects(publisher.publish("first"), /offline/);
  assert.deepEqual(events, ["upload"]);
  fail = false;
  await publisher.publish("second");
  assert.deepEqual(events, ["upload", "upload", "manifest", "notify"]);
});

test("manifest errors do not trigger revalidation and concurrent publications keep order", async () => {
  const events = [];
  let fail = true;
  const publisher = StylePublisher.make()
    .scope({ site: "site", release: "release" })
    .disk({
      async put(key, body) {
        events.push(body.toString());
        return { key, url: `https://assets.test/${key}` };
      },
    })
    .manifests({
      async write() {
        if (fail) {
          fail = false;
          throw new Error("store offline");
        }
        events.push("commit");
      },
    })
    .afterPublish(async () => {
      events.push("notify");
    });
  const a = publisher.publish("A");
  const b = publisher.publish("B");
  await assert.rejects(a, /store offline/);
  await b;
  assert.deepEqual(events, ["A", "B", "commit", "notify"]);
});

test("driver manager supports custom adapters, named disks and dependency injection", () => {
  let factories = 0;
  const disk = { async put() {} };
  const storage = Storage.make()
    .extend("memory", (options) => {
      factories++;
      assert.equal(options.example, 42);
      return disk;
    })
    .configure("assets", { driver: "memory", example: 42 });
  assert.equal(storage.disk("assets"), disk);
  assert.equal(storage.disk("assets"), disk);
  assert.equal(factories, 1);
  assert.throws(() => storage.disk("missing"), /not configured/);
  assert.throws(
    () => storage.extend("memory", () => disk),
    /already registered/,
  );
});

test("R2/S3 upload sets MIME/cache metadata and verifies the actual public bytes", async () => {
  const commands = [];
  const options = {
    bucket: "test-assets",
    url: "https://assets.test",
    verifyAttempts: 1,
    client: {
      async send(command) {
        commands.push(command.input);
      },
    },
    fetch: async () => new Response(".x{}"),
  };
  for (const disk of [R2Disk.make(options), S3Disk.make(options)]) {
    const result = await disk.put("styles/a.css", Buffer.from(".x{}"), {
      contentType: "text/css",
      cacheControl: "public, max-age=31536000, immutable",
    });
    assert.equal(result.url, "https://assets.test/styles/a.css");
  }
  assert.equal(commands[0].Bucket, "test-assets");
  assert.equal(commands[0].ContentType, "text/css");
  assert.equal(commands[0].CacheControl, "public, max-age=31536000, immutable");
  assert.equal(commands[0].ACL, undefined);
  for (const response of [
    new Response("", { status: 404 }),
    new Response("wrong bytes"),
  ]) {
    await assert.rejects(
      R2Disk.make({ ...options, fetch: async () => response }).put(
        "styles/a.css",
        Buffer.from(".x{}"),
      ),
      /manifest was not changed/,
    );
  }
});

test("R2 uses a real signed S3 request against an HTTP test origin, then verifies CDN delivery", async () => {
  const objects = new Map();
  let signed = false;
  const server = createServer(async (request, response) => {
    if (request.method === "PUT") {
      signed =
        request.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ") ?? false;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      objects.set(
        request.url.split("?")[0].replace("/bucket", ""),
        Buffer.concat(chunks),
      );
      response.setHeader("ETag", '"test"');
      response.end();
    } else {
      response.end(objects.get(request.url) ?? "missing");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    const disk = R2Disk.make({
      accountId: "a".repeat(32),
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      bucket: "bucket",
      endpoint,
      url: endpoint,
      clientConfig: { forcePathStyle: true },
      verifyAttempts: 1,
    });
    await disk.put("styles/test.css", Buffer.from(".test{color:red}"));
    assert.equal(signed, true);
    assert.equal(
      objects.get("/styles/test.css").toString(),
      ".test{color:red}",
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("authenticated manifest writes reject unsuccessful acknowledgments", async () => {
  const manifest = {
    version: 1,
    hash: "a".repeat(64),
    site: "site",
    release: "release",
    cssUrl: "https://assets.test/a.css",
    bytes: 1,
    gzipBytes: 21,
  };
  let headers;
  const store = HttpManifestStore.make({
    url: "https://cms.test/manifest",
    headers: { "X-Token": "test" },
    fetch: async (_url, options) => {
      headers = options.headers;
      return Response.json({ ok: true });
    },
  });
  await store.write(manifest);
  assert.equal(headers["X-Token"], "test");
  await assert.rejects(
    HttpManifestStore.make({
      url: "https://cms.test/manifest",
      fetch: async () => Response.json({ ok: false }),
    }).write(manifest),
    /publication failed/,
  );
});

test("revalidation signatures authenticate exact body and expire", async () => {
  let request;
  const webhook = RevalidationWebhook.make({
    url: "https://frontend.test/api/crosswind",
    secret: "secret",
    fetch: async (_url, options) => {
      request = options;
      return Response.json({ ok: true });
    },
  });
  await webhook.notify({
    site: "site",
    release: "release",
    hash: "a".repeat(64),
  });
  const proof = {
    body: request.body,
    timestamp: request.headers["X-Class-Catalog-Timestamp"],
    signature: request.headers["X-Class-Catalog-Signature"],
    secret: "secret",
  };
  assert.equal(verifyWebhook(proof), true);
  assert.equal(verifyWebhook({ ...proof, body: proof.body + " " }), false);
  assert.equal(verifyWebhook({ ...proof, now: Date.now() + 400_000 }), false);
  assert.equal(verifyWebhook({ ...proof, secret: "" }), false);
});

test("authenticated publication and revalidation refuse HTTP redirects", async (t) => {
  let leaked = 0;
  const server = createServer((request, response) => {
    if (request.url === "/redirect")
      response.writeHead(302, { Location: "/sink" }).end();
    else {
      leaked++;
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"ok":true}');
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/redirect`;
  const manifest = {
    version: 1,
    site: "demo",
    release: "r1",
    hash: "a".repeat(64),
    cssUrl: "https://assets.test/a.css",
    bytes: 1,
    gzipBytes: 21,
  };
  await assert.rejects(
    HttpManifestStore.make({
      url,
      headers: { "X-Token": "private-token" },
    }).write(manifest),
  );
  await assert.rejects(
    RevalidationWebhook.make({ url, secret: "private-token" }).notify(manifest),
  );
  assert.equal(leaked, 0);
});
