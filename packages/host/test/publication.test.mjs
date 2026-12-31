import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CatalogPublication,
  Platform,
  PlatformRepository,
  SqliteDatabase,
  SecretVault,
  HttpContentSource,
} from "../src/index.mjs";

test("publication uses HTTP content adapters, durable jobs and real CSS delivery; cache retry reuses the compiled file", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cloak-publication-"));
  const database = await SqliteDatabase.open(
    path.join(directory, "state.sqlite"),
  );
  let linked = true,
    deployed = true;
  let revision = "old-restored-revision",
    operation,
    manifest,
    compiles = 0,
    notifications = 0;
  const order = [];
  const token = "private-token-for-publication-test";
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const send = (data, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    };
    try {
      const body = JSON.parse(
        (await Array.fromAsync(request).then((chunks) =>
          Buffer.concat(chunks).toString(),
        )) || "{}",
      );
      if (url.pathname.startsWith("/content/")) {
        assert.equal(request.headers["x-crosswind-token"], token);
        if (url.pathname.endsWith("/invalidate")) {
          assert.deepEqual(
            { site: body.site, siteId: body.siteId },
            { site: "demo", siteId: 1 },
          );
          if (body.operation !== operation) {
            revision = "fresh-revision";
            operation = body.operation;
          }
          order.push("invalidate");
          return send({
            ok: true,
            site: "demo",
            siteId: 1,
            contentRevision: revision,
          });
        }
        if (url.pathname.endsWith("/manifest")) {
          if (request.method === "POST") {
            if (body.contentRevision !== revision) return send({}, 409);
            manifest = body;
            order.push("manifest");
            return send({ ok: true });
          }
          return send(manifest);
        }
        return send({
          version: 1,
          site: "demo",
          siteId: 1,
          publishing: true,
          contentRevision: revision,
          documents: [],
        });
      }
      if (url.pathname === "/api/crosswind") {
        assert.ok(manifest, "manifest must be committed before invalidation");
        assert.match(
          request.headers["x-class-catalog-signature"],
          /^[a-f0-9]{64}$/,
        );
        notifications++;
        order.push("notify");
        if (!deployed) return send({}, 404);
        return send({ ok: notifications > 1 }, notifications > 1 ? 200 : 503);
      }
      if (url.pathname.startsWith("/assets/")) {
        response.writeHead(200, { "Content-Type": "text/css" });
        return response.end(
          await readFile(path.join(directory, url.pathname.slice(8))),
        );
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(
        linked
          ? `<html><head><link rel="stylesheet" href="${manifest?.cssUrl}"></head><body>Demo</body></html>`
          : `<html><body><script>const css = ${JSON.stringify(manifest?.cssUrl)}</script></body></html>`,
      );
    } catch (error) {
      send({ error: error.message }, 500);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await database.close();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const repository = new PlatformRepository(
    database,
    new SecretVault(Buffer.alloc(32, 1).toString("base64")),
    { local: true },
  );
  await repository.migrate();
  await repository.addAgency({ id: "agency", name: "Agency" });
  await repository.addEnvironment("agency", {
    id: "demo-local",
    name: "local",
    project: "demo",
    contentUrl: `${base}/content/crosswind`,
    siteId: 1,
    frontendUrl: base,
    token,
    storage: { driver: "local", root: directory, url: `${base}/assets` },
  });
  await repository.addRelease("agency", "demo-local", {
    release: "r1",
    artifactHash: "a".repeat(64),
    artifactKey: "compiler",
    frontendUrls: [`${base}/api/crosswind`],
  });
  const platform = new Platform({
    repository,
    artifacts: {
      async get() {
        return { site: "demo", release: "r1" };
      },
    },
    compiler: {
      async compile() {
        compiles++;
        order.push("compile");
        return { css: ".flex{display:flex}", metadata: {} };
      },
    },
  });
  const adapter = CatalogPublication.make({
    runtime: async () => ({ repository, platform }),
    pollMs: 10,
  });
  const errors = [];
  const context = {
    run: { agency_id: "agency" },
    project: { id: "demo" },
    target: { frontendUrl: base },
    config: { environmentId: "demo-local" },
    publicationId: "operation-1",
    signal: AbortSignal.timeout(15_000),
    output: async (line) => errors.push(line),
    checkpoint: async (data) => {
      context.saved = data;
    },
  };
  context.prepared = (await adapter.prepare(context)).data;
  assert.equal(context.prepared.contentRevision, "fresh-revision");
  const publication = await adapter.publish(context);
  assert.equal(
    publication.status,
    "passed",
    [publication.detail, ...errors].join("\n"),
  );
  context.published = publication.data;
  const verified = await adapter.verify(context);
  assert.equal(verified.status, "passed");
  assert.equal(verified.data.observed.release, "r1");
  assert.equal(verified.data.observed.hash, manifest.hash);
  assert.equal(publication.data.deliveries[0].status, "acknowledged");
  assert.deepEqual(order, [
    "invalidate",
    "compile",
    "manifest",
    "notify",
    "notify",
  ]);
  assert.equal(compiles, 1);
  assert.equal(notifications, 2);
  await assert.rejects(
    repository.job("different-agency", context.published.jobs[0]),
    /not found/,
  );
  context.previous = context.published;
  context.prepared = (await adapter.prepare(context)).data;
  context.published = (await adapter.publish(context)).data;
  assert.equal((await adapter.verify(context)).status, "passed");
  assert.equal(compiles, 1, "a verification retry must reuse successful jobs");
  linked = false;
  await assert.rejects(adapter.verify(context), /did not link/);
  linked = true;
  deployed = false;
  platform.awaitDeploymentMs = 0;
  context.previous = undefined;
  const missing = await adapter.publish(context);
  assert.equal(missing.status, "failed");
  assert.equal(missing.data.deliveries[0].published, true);
  assert.equal(missing.data.deliveries[0].status, "failed");
  assert.ok(missing.detail.includes(`${base}/api/crosswind`));
  const previousCompiles = compiles;
  context.previous = missing.data;
  deployed = true;
  const resumed = await adapter.publish(context);
  assert.equal(resumed.status, "passed", resumed.detail);
  assert.deepEqual(resumed.data.jobs, missing.data.jobs);
  assert.equal(compiles, previousCompiles);
  // A historic success without a matching receipt must never turn into a delivery claim.
  await database.query(
    "UPDATE jobs SET notifications='[]' WHERE id=$1 RETURNING id",
    [resumed.data.jobs[0]],
  );
  context.previous = resumed.data;
  const legacy = await adapter.publish(context);
  assert.equal(legacy.status, "failed");
  assert.equal(legacy.data.deliveries[0].status, "unverified");
  const cssPath = path.join(
    directory,
    new URL(manifest.cssUrl).pathname.slice(8),
  );
  await writeFile(cssPath, "corrupted");
  await assert.rejects(adapter.verify(context), /does not match/);
  revision = "new-editor-change";
  await assert.rejects(adapter.verify(context), /changed during publication/);
  context.project.id = "different-site";
  await assert.rejects(adapter.prepare(context), /does not match/);
});

test("Content revision invalidation forwards cancellation and validates returned scope", async () => {
  const controller = new AbortController();
  const environment = {
    content_url: "http://localhost/crosswind",
    project: "demo",
    site_id: 1,
    credentials: { token: "test-token" },
  };
  let request;
  const source = new HttpContentSource(environment, {
    fetch: async (url, options) => {
      request = { url, options };
      if (!options.body)
        return Response.json({
          version: 1,
          site: "demo",
          siteId: 1,
          publishing: true,
          documents: [],
          contentRevision: "r1",
        });
      return Response.json({
        ok: true,
        site: "other",
        siteId: 1,
        contentRevision: "r1",
      });
    },
  });
  await assert.rejects(
    source.invalidate("operation", { signal: controller.signal }),
    /did not confirm/,
  );
  assert.equal(request.options.headers["X-Crosswind-Token"], "test-token");
  assert.equal(JSON.parse(request.options.body).operation, "operation");
  controller.abort();
  assert.equal(request.options.signal.aborted, true);
});
