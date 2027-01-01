import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CssHost } from "../src/host.mjs";
import { fileURLToPath } from "node:url";
import { RevalidationWebhook } from "@crosswindcss/publisher";

const token = "cms-and-frontend-secret-1234";
const ciToken = "ci-upload-credential-0123456789";
const artifact = (release, css = "@tailwind utilities;") => ({
  version: 1,
  format: "crosswind-compiler",
  site: "demo",
  release,
  runtime: "module.exports={config:{},select(){return{entries:['shell'],candidates:[]}}}",
  css,
  catalog: { entries: { shell: { candidates: ["flex"] } } },
  mappings: {},
  baseEntries: ["shell"],
  baselineBytes: 10,
  baselineGzipBytes: 5,
  compiler: { tailwind: "3.4.4" },
});

async function serve(handler) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const [status, value] = await handler(request, body);
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function fixture(t, { listen = true, ...overrides } = {}) {
  const data = await mkdtemp(path.join(os.tmpdir(), "crosswind-host-"));
  const manifests = new Map();
  let live = "r1";
  const cms = await serve(async (request, body) => {
    if (request.headers["x-crosswind-token"] !== token) return [403, {}];
    const url = new URL(request.url, "http://cms");
    if (url.pathname.endsWith("/catalog/manifest") && request.method === "POST") {
      manifests.set(body.release, body);
      return [200, { ok: true }];
    }
    if (url.pathname.endsWith("/catalog/manifest"))
      return manifests.has(url.searchParams.get("release"))
        ? [200, manifests.get(url.searchParams.get("release"))]
        : [404, {}];
    return [
      200,
      { version: 1, site: "demo", siteId: "site-7", publishing: true, contentRevision: "c1", documents: [] },
    ];
  });
  const frontend = await serve(async (_request, body) =>
    body.release === live ? [200, { ok: true }] : [409, { ok: false, error: "CSS release mismatch" }],
  );
  const logs = [];
  const host = await CssHost.open({
    data,
    local: true,
    log: (line) => logs.push(line),
    compiler: { compile: async () => ({ css: ".flex{display:flex}", metadata: {} }) },
    disk: () => ({ put: async (key) => ({ url: `https://assets.test/${key}` }) }),
    fetch: async (url, options) => new URL(url).origin === "https://assets.test"
      ? new Response(".flex{display:flex}", { headers: { "content-type": "text/css" } })
      : fetch(url, options),
    ...overrides,
  });
  t.after(async () => {
    await host.close();
    cms.server.close();
    frontend.server.close();
    await rm(data, { recursive: true, force: true });
  });
  const applied = await host.apply({
    agency: "agency",
    environments: [
      {
        id: "demo-staging",
        project: "demo",
        name: "staging",
        siteId: "site-7",
        contentUrl: `${cms.url}/demo/catalog`,
        frontendUrl: frontend.url,
        token,
        storage: { driver: "r2", bucket: "assets", url: "https://assets.test" },
      },
    ],
    connectors: [{ id: "ci", token: ciToken, environments: ["staging"] }],
  });
  const address = listen ? await host.listen({ port: 0 }) : null;
  const base = address && `http://127.0.0.1:${address.port}`;
  const call = async (route, value, credential = ciToken) => {
    const response = await fetch(`${base}${route}`, {
      method: value === undefined ? "GET" : "POST",
      headers: {
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
        "X-Crosswind-Token": token,
        "Content-Type": "application/json",
      },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const ready = async (release) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { body } = await call(`/api/connector/v1/releases/demo-staging/${release}`);
      if (body.ready) return body;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Release ${release} never became ready.`);
  };
  return { host, data, base, call, ready, applied, manifests, logs, setLive: (value) => (live = value) };
}

test("host applies configuration without storing plaintext secrets", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.applied.connectors, [{ id: "ci", environments: ["staging"] }]);
  const settings = await readFile(path.join(f.data, "host.json"), "utf8");
  const database = await readFile(path.join(f.data, "platform.sqlite"));
  for (const secret of [token, ciToken]) {
    assert.equal(settings.includes(secret), false);
    assert.equal(database.includes(secret), false);
  }
  assert.equal((await stat(path.join(f.data, "vault.key"))).mode & 0o077, 0);
  // Re-applying is idempotent and keeps existing secrets when they are omitted.
  await f.host.apply({
    agency: "agency",
    environments: [{ ...f.applied.environments[0], contentUrl: (await f.host.repository.environment("agency", "demo-staging")).content_url }],
  });
  const environment = await f.host.repository.environment("agency", "demo-staging", { secrets: true });
  assert.equal(environment.credentials.token, token);
});

test("CI release, readiness, CMS events, and cutover over HTTP", async (t) => {
  const f = await fixture(t);
  const uploaded = await f.call("/api/connector/v1/releases", {
    environment: "demo-staging",
    artifact: artifact("r1"),
  });
  assert.equal(uploaded.status, 201);
  const first = await f.ready("r1");
  assert.equal(first.manifest.cssUrl.startsWith("https://assets.test/styles/agency/staging/demo/r1/"), true);

  const event = await f.call(
    "/api/events/agency/demo-staging",
    { version: 1, siteId: "site-7", event: "content-changed" },
    null,
  );
  assert.deepEqual([event.status, event.body.ok], [202, true]);

  // A new release publishes before its deployment and waits for it.
  const second = await f.call("/api/connector/v1/releases", {
    environment: "demo-staging",
    artifact: artifact("r2", "@tailwind utilities;/*2*/"),
  });
  assert.equal(second.status, 201);
  assert.equal((await f.ready("r2")).active, true);
  f.setLive("r2");
  await f.host.connector("publish", { environment: "demo-staging" }, { trusted: true });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!(await f.ready("r1")).active) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal((await f.ready("r1")).active, false);
  assert.deepEqual(
    (await f.host.status()).environments[0].releases,
    ["r2"],
  );
});

test("host rejects bad credentials, foreign scopes, and new webhook URLs from CI", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.call("/api/connector/v1/status", undefined, "wrong")).status, 401);
  const wrongEvent = await fetch(`${f.base}/api/events/agency/demo-staging`, {
    method: "POST",
    headers: { "X-Crosswind-Token": "wrong-token-value-000000000000" },
    body: JSON.stringify({ version: 1, siteId: "site-7", event: "content-changed" }),
  });
  assert.equal(wrongEvent.status, 403);
  await f.host.apply({
    agency: "agency",
    environments: [],
    connectors: [{ id: "prod-ci", token: ciToken, environments: ["production"] }],
  });
  const foreign = await f.call("/api/connector/v1/releases", {
    environment: "demo-staging",
    artifact: artifact("r1"),
  });
  assert.equal(foreign.status, 403);
  await f.host.apply({
    agency: "agency",
    environments: [],
    connectors: [{ id: "ci", token: ciToken, environments: ["*"] }],
  });
  const redirected = await f.call("/api/connector/v1/releases", {
    environment: "demo-staging",
    artifact: artifact("r1"),
    frontendUrls: ["https://attacker.test/api/crosswind"],
  });
  assert.equal(redirected.status, 400);
  assert.match(redirected.body.error, /Configure frontend notification URLs/);
  // Operators (SSH) can enrol a preview URL and retire releases.
  const preview = await f.host.connector(
    "releases",
    { environment: "demo-staging", artifact: artifact("r1"), frontendUrls: ["https://preview.test/api/crosswind"] },
    { trusted: true },
  );
  assert.equal(preview.release.created, true);
  const retired = await f.host.connector("retire", { environment: "demo-staging", release: "r1" }, { trusted: true });
  assert.equal(retired.active, false);
  await assert.rejects(
    f.host.connector("retire", { environment: "demo-staging", release: "r1" }, { scopes: ["*"] }),
    /Endpoint not found/,
  );
});

test("a renamed block fails before the worker can replace the prior manifest", async (t) => {
  const selector = fileURLToPath(new URL("../../cms/src/selector.cjs", import.meta.url));
  let block = "hero";
  const f = await fixture(t, {
    listen: false, compiler: undefined,
    source: () => ({ snapshot: async () => ({
      contentRevision: block,
      documents: [{ id: "7", type: "page", blocks: [block], candidates: [] }],
    }) }),
  });
  const input = artifact("r1");
  input.runtime = `module.exports={config:{},select:require(${JSON.stringify(selector)}).createSelector({
    coverage:"strict",entries:{hero:"shell"},mappingFile:"demo.cjs"
  })}`;
  const { platform, repository } = f.host;
  const { jobs } = await platform.release("agency", "demo-staging", input);
  assert.equal((await platform.run(jobs[0])).state, "succeeded");
  const before = f.manifests.get("r1");
  assert.ok(before);
  block = "heroFeature";
  const [id] = await platform.enqueue("agency", "demo-staging");
  assert.equal((await platform.run(id)).state, "failed");
  const job = await repository.job("agency", id);
  assert.match(job.error, /CW_UNMAPPED_BLOCK.*7.*heroFeature.*demo.cjs/);
  assert.equal(job.attempts, 1);
  assert.equal(f.manifests.get("r1"), before);
  assert.equal((await platform.readiness("agency", "demo-staging", "r1")).ready, false);
});

test("a missing receiver cannot turn green until the operator retries delivery", async (t) => {
  const { host } = await fixture(t, { listen: false });
  host.platform.awaitDeploymentMs = 0;
  let status = 404;
  host.platform.notify = (url, secret, manifest) => new RevalidationWebhook({
    url, secret, fetch: async () => Response.json({ ok: status === 200 }, { status }),
  }).notify(manifest);
  const environment = "demo-staging";
  const { jobs: [job] } = await host.platform.release("agency", environment, artifact("r1"));
  await host.drain();
  const result = await host.status();
  assert.equal(result.ok, false);
  assert.equal(result.jobs[0].published, true);
  assert.equal(result.jobs[0].delivery.status, "failed");
  assert.deepEqual(result.jobs[0].delivery.acknowledged, []);
  await assert.rejects(host.connector("retry", { job, environment }, { scopes: ["*"] }), /not found/);
  status = 200;
  await host.connector("retry", { job, environment }, { trusted: true });
  await host.drain();
  assert.equal((await host.status()).ok, true);
  assert.equal((await host.status()).jobs[0].delivery.status, "acknowledged");
});

test("the host terminates stuck trusted code at the configured deadline", { timeout: 5000 }, async (t) => {
  const { host } = await fixture(t, { listen: false, compiler: undefined, compileTimeoutMs: 250 });
  const stuck = artifact("r1");
  stuck.runtime = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000)";
  const { jobs: [job] } = await host.platform.release("agency", "demo-staging", stuck);
  await host.drain();
  assert.match((await host.repository.job("agency", job)).error, /Compile CSS.*250 ms/);
  assert.equal((await host.status()).ok, false);
  await assert.rejects(host.apply({ agency: "agency", compileTimeoutMs: -1 }), /positive/);
});

test("shutdown interrupts a compiler and leaves work queued for restart", { timeout: 5000 }, async (t) => {
  const entered = Promise.withResolvers();
  const { host, data } = await fixture(t, {
    listen: false,
    compiler: { compile: (_artifact, _snapshot, { signal }) => {
      entered.resolve(signal);
      return new Promise(() => {});
    } },
  });
  const { jobs: [job] } = await host.platform.release("agency", "demo-staging", artifact("r1"));
  const running = host.drain();
  const signal = await entered.promise;
  await host.close();
  await running;
  assert.equal(signal.aborted, true);
  const restarted = await CssHost.open({ data, local: true });
  try {
    assert.equal((await restarted.repository.job("agency", job)).status, "queued");
    assert.equal((await restarted.repository.ready())[0].id, job);
  } finally {
    await restarted.close();
  }
});

test("an unconfigured host answers health checks", async (t) => {
  const data = await mkdtemp(path.join(os.tmpdir(), "crosswind-host-"));
  const host = await CssHost.open({ data, local: true, log: () => {} });
  t.after(async () => {
    await host.close();
    await rm(data, { recursive: true, force: true });
  });
  const { port } = await host.listen({ port: 0 });
  const response = await fetch(`http://127.0.0.1:${port}/status`);
  assert.deepEqual(await response.json(), { ok: true, protocol: 1, configured: false });
});

test("operator status detects catalog drift independently of worker health", async (t) => {
  const { host, manifests } = await fixture(t, { listen: false });
  await host.platform.release("agency", "demo-staging", artifact("r1"));
  await host.drain();
  assert.equal((await host.status()).ok, true);
  manifests.set("r1", { ...manifests.get("r1"), contentRevision: "old" });
  assert.equal((await host.status({ verify: false })).ok, true);
  const status = await host.status();
  assert.equal(status.ok, false);
  assert.equal(status.publications[0].state, "manifest_mismatch");
  manifests.clear();
  assert.equal((await host.status()).publications[0].state, "manifest_unavailable");
});

test("operator settings preserve opt-in inventory and validate the slot budget", async (t) => {
  const { host, data, applied } = await fixture(t, { listen: false });
  const env = { ...applied.environments[0], contentUrl: (await host.repository.environment("agency", "demo-staging")).content_url };
  const read = async () => (await host.repository.environment("agency", env.id, { secrets: true })).credentials;
  assert.equal((await read()).wordpressInventory, undefined);
  assert.equal(host.repository.slots, 1);
  await assert.rejects(host.apply({ agency: "agency", slots: 0 }), /slots/);
  await assert.rejects(host.apply({ agency: "agency", slots: 33 }), /slots/);
  await assert.rejects(host.apply({ agency: "agency", environments: [{ ...env, wordpressInventory: "false" }] }), /boolean/);
  await host.apply({ agency: "agency", slots: 2, environments: [{ ...env, wordpressInventory: true }] });
  await host.apply({ agency: "agency", environments: [env] });
  assert.equal((await read()).wordpressInventory, true);
  assert.equal((await CssHost.settings(data)).slots, 2);
  await host.apply({ agency: "agency", environments: [{ ...env, wordpressInventory: false }] });
  assert.equal((await read()).wordpressInventory, false);
});

test("a new environment can start during a save without overlapping jobs on the same site", { timeout: 5000 }, async (t) => {
  const { host } = await fixture(t, { listen: false });
  await host.apply({ agency: "agency", slots: 2 });
  const started = [];
  const running = new Map();
  const jobs = new Map([["a1", "a"], ["a2", "a"]]);
  host.repository.ready = async () => [...jobs].map(([id, environment_id]) => ({ id, environment_id }));
  host.platform.run = async (id) => {
    started.push(id);
    await new Promise(resolve => running.set(id, resolve));
    jobs.delete(id);
    return { state: "succeeded" };
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const drain = host.drain();
  await tick();
  assert.deepEqual(started, ["a1"]);
  jobs.set("b1", "b");
  jobs.set("c1", "c");
  assert.equal(host.drain(), drain);
  await tick();
  assert.deepEqual(started, ["a1", "b1"]);
  running.get("b1")();
  await tick();
  assert.deepEqual(started, ["a1", "b1", "c1"]);
  running.get("a1")();
  await tick();
  assert.deepEqual(started, ["a1", "b1", "c1", "a2"]);
  running.get("c1")();
  running.get("a2")();
  await drain;
});
