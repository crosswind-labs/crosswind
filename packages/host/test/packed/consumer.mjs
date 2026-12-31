import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as compiler from "@crosswindcss/compiler";
import * as managed from "@crosswindcss/compiler/managed";
import * as host from "@crosswindcss/host";
import * as server from "@crosswindcss/host/host";
import * as artifacts from "@crosswindcss/host/package";
import * as cloak from "@crosswindcss/cloak";
import * as selector from "@crosswindcss/cloak/select";
import { contentCandidates } from "@crosswindcss/cloak/candidates";
import { variantEntries } from "@crosswindcss/cloak/variants";

const input = JSON.parse(await readFile("input.json", "utf8"));
const release = JSON.parse(await readFile("release.json", "utf8"));
const snapshot = (hero) => ({
  version: 1,
  site: "demo",
  siteId: "blog",
  publishing: true,
  contentRevision: hero ? "v2" : "v1",
  documents: [
    { id: "home", type: "page", blocks: hero ? ["hero"] : [], candidates: ["underline"] },
  ],
});

test("installed entry points match the declaration files", () => {
  for (const value of [
    compiler.compileRuntime,
    compiler.compileCandidates,
    compiler.unionCandidates,
    managed.prepare,
    managed.readAssets,
    host.CssHost,
    host.ThreadCompiler,
    host.HostError,
    host.TrustedNodeCompiler,
    artifacts.validatePackage,
    artifacts.LocalArtifactStore,
    selector.selectCloakRelease,
    contentCandidates,
    variantEntries,
  ])
    assert.equal(typeof value, "function");
  for (const key of ["CssHost", "HostError", "ThreadCompiler", "hostProtocol"])
    assert.equal(server[key], host[key]);
  assert.equal(server.hostProtocol, 1);
  assert.equal(compiler.prepare, undefined);
  assert.equal(artifacts.CssHost, undefined);
  assert.equal(cloak.CloakCompiler, host.TrustedNodeCompiler);
  assert.equal(cloak.CloakThreadCompiler, host.ThreadCompiler);
  assert.equal(selector.CloakCompiler, undefined);
});

test("both CLI outputs run after deleting the sources and original node_modules", async () => {
  const executors = [
    new host.TrustedNodeCompiler({ trusted: true }),
    new cloak.CloakCompiler({ trusted: true }),
    new host.ThreadCompiler(),
    new cloak.CloakThreadCompiler(),
  ];
  const first = await executors[0].compile(input, snapshot(false));
  assert.doesNotMatch(first.css, /padding:37px/);
  const expected = await executors[0].compile(input, snapshot(true));
  assert.match(expected.css, /box-sizing:border-box/);
  assert.match(expected.css, /padding:37px/);
  assert.match(expected.css, /text-decoration(-line)?:underline/);
  assert.doesNotMatch(expected.css, /bg-red-500/);
  for (const executor of executors) {
    for (const artifact of [input, release]) {
      const result = await executor.compile(artifacts.validatePackage(artifact), snapshot(true));
      assert.equal(result.css, expected.css);
      assert.deepEqual(result.metadata.selectedEntries, ["hero", "page", "shell"]);
      assert.equal(result.metadata.candidateCount, 4);
      assert.equal(Object.hasOwn(result.metadata, "baselineBytes"), false);
      assert.equal(Object.hasOwn(result.metadata, "coverage"), false);
    }
  }
});

test("the authenticated release route accepts the real bundle and keeps the raw limit", async (t) => {
  const token = "crosswind-compiler-test-token";
  let published, css;
  const service = await host.CssHost.open({
    data: "data",
    local: true,
    log() {},
    source: () => ({ snapshot: async () => snapshot(true) }),
    manifests: () => ({
      read: async () => published,
      write: async (value) => {
        published = value;
      },
    }),
    disk: () => ({
      put: async (key, body) => {
        css = body.toString();
        return { url: `https://assets.example/${key}` };
      },
    }),
    fetch: async () => new Response(css, { headers: { "Content-Type": "text/css" } }),
  });
  t.after(() => service.close());
  service.platform.notify = async () => {};
  await service.apply({
    agency: "demo",
    environments: [
      {
        id: "test",
        name: "test",
        project: "demo",
        siteId: "blog",
        token,
        contentUrl: "https://cms.example",
        frontendUrl: "https://site.example",
        storage: { driver: "local", root: "assets", url: "https://assets.example" },
      },
    ],
    connectors: [{ id: "test", token, environments: ["test"] }],
  });
  const { port } = await service.listen({ port: 0 });
  const upload = (artifact) =>
    fetch(`http://127.0.0.1:${port}/api/connector/v1/releases`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ environment: "test", artifact }),
    });
  assert.equal((await upload({ ...input, css: "a".repeat(3_500_000) })).status, 413);
  assert.equal((await upload({ ...release, version: 2 })).status, 400);
  assert.equal((await upload({ ...release, site: "other" })).status, 400);
  assert.deepEqual((await service.status()).environments[0].releases, []);
  const response = await upload(release);
  assert.equal(response.status, 201);
  const { jobs } = await response.json();
  for (let attempt = 0; attempt < 200; ++attempt) {
    const job = await service.repository.job("demo", jobs[0]);
    if (job.status === "succeeded") break;
    assert.equal(job.error, null);
    await delay(50);
  }
  const job = await service.repository.job("demo", jobs[0]);
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(published.contentRevision, "v2");
  assert.equal(published.release, release.release);
  assert.match(css, /padding:37px/);
});

test("portable Tailwind 4 keeps its theme and plugin on Host and Cloak after source deletion", async () => {
  const raw = JSON.parse(await readFile("input-v4.json", "utf8"));
  const prepared = JSON.parse(await readFile("release-v4.json", "utf8"));
  const executors = [
    new host.TrustedNodeCompiler({ trusted: true }),
    new cloak.CloakCompiler({ trusted: true }),
    new host.ThreadCompiler(),
    new cloak.CloakThreadCompiler(),
  ];
  const { css: expected } = await executors[0].compile(raw, snapshot(true));
  assert.match(expected, /--spacing-hero: 37px/);
  assert.match(expected, /\.p-hero\s*\{/);
  assert.match(expected, /\.packed\s*\{/);
  assert.doesNotMatch(expected, /bg-red-500/);
  for (const executor of executors) {
    for (const artifact of [raw, prepared]) {
      const add = await executor.compile(artifact, snapshot(true));
      const remove = await executor.compile(artifact, snapshot(false));
      const undo = await executor.compile(artifact, snapshot(true));
      assert.equal(add.css, expected);
      assert.doesNotMatch(remove.css, /spacing-hero|\.p-hero/);
      assert.equal(undo.css, expected);
    }
  }
});
