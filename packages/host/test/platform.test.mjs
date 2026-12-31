import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  SqliteDatabase,
  PostgresDatabase,
  SecretVault,
  PlatformRepository,
  LocalArtifactStore,
  Platform,
  TrustedNodeCompiler,
  SupersededError,
  sessionToken,
  readSession,
  compilerRelease,
  validatePackage,
} from "../src/index.mjs";
import { ReleaseMismatchError } from "@crosswindcss/publisher";
import { ThreadCompiler } from "../src/host.mjs";

const token = "test-publishing-secret-123456789";
const artifact = {
  version: 1,
  format: "crosswind-compiler",
  site: "demo",
  release: "r1",
  runtime:
    'module.exports={config:{},select(){return{entries:["shell","used"],candidates:["p-[37px]"]}}}',
  css: "@tailwind utilities;",
  catalog: {
    entries: {
      shell: { candidates: ["flex"] },
      used: { candidates: ["text-red-500"] },
      unused: { candidates: ["bg-pink-500"] },
    },
  },
  mappings: {
    "blocks/hero": {
      variants: { primary: "used", secondary: "unused" },
      groups: [],
    },
  },
  baseEntries: ["shell"],
  baselineBytes: 1000,
  baselineGzipBytes: 500,
  compiler: { tailwind: "3.4.4" },
};
const snapshot = {
  version: 1,
  siteId: 1,
  site: "demo",
  publishing: true,
  contentRevision: "revision1",
  documents: [
    {
      blocks: [
        {
          name: "blocks/hero",
          attrs: { className: "p-[37px]" },
          data: { variant: "primary" },
        },
      ],
    },
  ],
};

// ready() and the worker slot leases are global. A unique agency alone cannot
// isolate them from earlier test runs or from other concurrent test processes.
async function postgresFixture(t) {
  const schema = `crosswind_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.PLATFORM_TEST_DATABASE_URL);
  url.searchParams.set("search_path", schema);
  const database = await PostgresDatabase.open(url.href);
  try {
    await database.query(`CREATE SCHEMA ${schema}`);
  } catch (error) {
    await database.close();
    throw error;
  }
  t.after(async () => {
    try {
      await database.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await database.close();
    }
  });
  return database;
}

for (const driver of [
  "sqlite",
  ...(process.env.PLATFORM_TEST_DATABASE_URL ? ["postgres"] : []),
]) {
  async function fixture(t, options = {}) {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "crosswind-host-test-"),
    );
    const database =
      driver === "sqlite"
        ? await SqliteDatabase.open(path.join(directory, "state.sqlite"))
        : await postgresFixture(t);
    if (driver === "sqlite") t.after(() => database.close());
    t.after(() => rm(directory, { recursive: true, force: true }));
    let now = Date.now();
    const vault = new SecretVault(Buffer.alloc(32, 7).toString("base64"));
    const repository = new PlatformRepository(database, vault, {
      local: true,
      clock: () => now,
      leaseMs: 5000,
      ...options,
    });
    await repository.migrate();
    const agency = `test-${randomUUID()}`,
      environment = `${agency}-local`;
    await repository.addAgency({ id: agency, name: "Test agency" });
    await repository.addEnvironment(agency, {
      id: environment,
      project: "demo",
      name: "local",
      siteId: 1,
      contentUrl: "http://localhost:8080/demo/content",
      frontendUrl: "http://localhost:4598",
      token,
      storage: {
        driver: "local",
        root: path.join(directory, "css"),
        url: "http://localhost:4940/api/assets",
      },
    });
    let compiles = 0,
      uploads = 0,
      commits = 0,
      notifications = 0;
    const artifacts = new LocalArtifactStore(path.join(directory, "packages"));
    const manifests = new Map();
    const platform = new Platform({
      repository,
      artifacts,
      fetch: async () =>
        new Response(".flex{display:flex}", {
          headers: { "content-type": "text/css; charset=utf-8" },
        }),
      compiler: {
        async compile() {
          compiles++;
          return { css: ".flex{display:flex}", metadata: {} };
        },
      },
      source: () => ({
        async snapshot() {
          return structuredClone(snapshot);
        },
      }),
      manifests: () => ({
        async read(release) {
          return manifests.get(release);
        },
        async write(manifest) {
          commits++;
          manifests.set(manifest.release, manifest);
        },
      }),
      disk: () => ({
        async put(key) {
          uploads++;
          return { url: `http://localhost:4940/api/assets/${key}` };
        },
      }),
      notify: async () => {
        notifications++;
      },
    });
    await platform.registerRelease(agency, environment, options.input ?? artifact, [
      "http://localhost:4598/api/crosswind",
    ]);
    return {
      database,
      repository,
      vault,
      agency,
      environment,
      artifacts,
      platform,
      directory,
      advance(ms) {
        now += ms;
      },
      manifests,
      counts: () => ({ compiles, uploads, commits, notifications }),
    };
  }
  test(`${driver}: unchanged styles still publish, verify and notify for the new revision`, async (t) => {
    const f = await fixture(t, {
      input: {
        version: 1, format: "crosswind-managed-release", architecture: "portable",
        site: "demo", release: "r1", executable: "fixture",
        compiler: { tailwind: "3.4.4", node: 24 },
        provenance: { lockfileSha256: "e".repeat(64) },
        styleInputs: "blocks-and-candidates-v1",
      },
    });
    const doc = { id: "7", type: "page", blocks: ["hero"], candidates: [] };
    let revision = 0;
    f.platform.source = () => ({ snapshot: async () => ({
      ...snapshot, sourceSequence: ++revision, contentRevision: "managed-" + revision, documents: [doc],
    }) });
    const save = async () => {
      const [id] = await f.platform.enqueue(f.agency, f.environment);
      return (await f.platform.run(id)).state;
    };
    assert.equal(await save(), "succeeded");
    assert.equal(await save(), "succeeded");
    assert.equal(f.manifests.get("r1").contentRevision, "managed-2");
    assert.deepEqual(f.counts(), { compiles: 1, uploads: 2, commits: 2, notifications: 2 });
    doc.candidates.push("px-4");
    assert.equal(await save(), "succeeded");
    doc.blocks.length = 0;
    assert.equal(await save(), "succeeded");
    assert.equal(f.counts().compiles, 3);
    f.platform.fetcher = async () => new Response("wrong bytes");
    assert.equal(await save(), "failed");
    assert.deepEqual(f.counts(), { compiles: 3, uploads: 5, commits: 4, notifications: 4 });
  });

  test(`${driver}: accept, compile, publish, notify, and retain history`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.accept(f.agency, f.environment, token, {
      version: 1,
      siteId: 1,
      event: "content-changed",
    });
    assert.equal((await f.platform.run(id)).state, "succeeded");
    assert.deepEqual(f.counts(), {
      compiles: 1,
      uploads: 1,
      commits: 1,
      notifications: 1,
    });
    assert.equal((await f.platform.run(id)).state, "done");
    assert.deepEqual(
      (await f.repository.events(f.agency, id))
        .map((event) => event.phase)
        .sort(),
      [
        "compile",
        "inventory",
        "publish",
        "published",
        "queued",
        "refresh",
        "started",
        "succeeded",
      ],
    );
    assert.equal((await f.repository.jobs(f.agency))[0].status, "succeeded");
    const release = (await f.repository.releases(f.agency))[0];
    assert.equal(
      (await f.repository.releaseJobs(f.agency, release.id))[0].id,
      id,
    );
    assert.deepEqual(await f.repository.releaseJobs("other", release.id), []);
  });

  test(`${driver}: CSS progress is visible while compilation is in progress`, async (t) => {
    const f = await fixture(t);
    let started, resume;
    const compiling = new Promise((resolve) => {
      started = resolve;
    });
    const held = new Promise((resolve) => {
      resume = resolve;
    });
    f.platform.compiler = {
      compile: async () => {
        started();
        await held;
        return { css: ".flex{display:flex}", metadata: {} };
      },
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    const result = f.platform.run(id);
    await compiling;
    const job = (await f.repository.jobs(f.agency)).find(
      (job) => job.id === id,
    );
    assert.equal(job.current_phase, "compile");
    assert.equal(job.status, "running");
    resume();
    assert.equal((await result).state, "succeeded");
    await assert.rejects(
      f.repository.progress(
        { job, owner: "expired-owner" },
        "compile",
        "Late update.",
      ),
    );
  });
  test(`${driver}: content, manifests, and repository storage are independent ports`, async (t) => {
    const f = await fixture(t);
    f.platform.repository = new Proxy(f.repository, {
      get(target, key) {
        assert.ok(
          !["database", "event"].includes(key),
          "the engine must use repository operations",
        );
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal((await f.platform.run(id)).state, "succeeded");
    // Readiness uses the manifest store even if content access is unavailable.
    f.platform.source = () => {
      throw new Error("CMS unavailable");
    };
    assert.equal(
      (await f.platform.readiness(f.agency, f.environment, "r1")).ready,
      true,
    );
  });
  test(`${driver}: only verified public CSS can replace a working manifest`, async (t) => {
    const f = await fixture(t);
    const run = async () => {
      const [id] = await f.platform.enqueue(f.agency, f.environment);
      try {
        await f.platform.run(id);
      } catch {
        // Transient public delivery failures are retried by the worker.
      }
      return f.repository.job(f.agency, id);
    };
    assert.equal((await run()).status, "succeeded");
    const previous = f.manifests.get("r1");
    const css = ".flex{display:flex}";
    for (const [status, type, body, message] of [
      [404, "text/css", css, /HTTP 404/],
      [200, "text/plain", css, /content type/],
      [200, "text/cssx", css, /content type/],
      [200, "text/css", css + " ", /does not match/],
      [200, "text/css", css.slice(1), /does not match/],
      [200, "text/css", css.replace("flex", "grid"), /does not match/],
    ]) {
      f.platform.fetcher = async () =>
        new Response(body, {
          status,
          headers: { "content-type": type },
        });
      const job = await run();
      assert.match(job.error, message);
      assert.equal(job.status, status === 404 ? "queued" : "failed");
      assert.equal(f.manifests.get("r1"), previous);
    }
    f.platform.disk = () => ({
      put: async () => ({ url: "https://other.test/x.css" }),
    });
    let requests = 0;
    f.platform.fetcher = async () => {
      requests++;
    };
    assert.match((await run()).error, /origin/);
    assert.equal(requests, 0);
    assert.equal(f.counts().notifications, 1);
    assert.equal(f.manifests.get("r1"), previous);
  });
  test(`${driver}: manifest-store failure retains the old pointer and does not notify`, async (t) => {
    const f = await fixture(t);
    const previous = { release: "r1", hash: "previous" };
    f.manifests.set("r1", previous);
    const manifests = f.platform.manifests;
    f.platform.manifests = () => ({
      read: async (release) => f.manifests.get(release),
      write: async () => {
        throw Object.assign(new Error("Manifest store unavailable"), {
          code: "ECONNRESET",
        });
      },
    });
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    await assert.rejects(f.platform.run(id), /Manifest store unavailable/);
    assert.equal(f.manifests.get("r1"), previous);
    assert.equal(f.counts().notifications, 0);
    assert.equal((await f.repository.job(f.agency, id)).manifest, null);
    f.platform.manifests = manifests;
    f.advance(3000);
    assert.equal((await f.platform.run(id)).state, "succeeded");
    assert.notEqual(f.manifests.get("r1"), previous);
  });
  test(`${driver}: scope access to agencies and encrypt credentials`, async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      f.repository.environment("other", f.environment),
      /not found/,
    );
    assert.deepEqual(await f.repository.jobs("other"), []);
    assert.equal(
      "credentials" in
        (await f.repository.environment(f.agency, f.environment)),
      false,
    );
    const stored = (
      await f.database.query("SELECT secrets FROM environments WHERE id=$1", [
        f.environment,
      ])
    )[0].secrets;
    assert.equal(stored.includes(token), false);
    await assert.rejects(
      f.platform.accept(f.agency, f.environment, "wrong", {
        version: 1,
        siteId: 1,
        event: "content-changed",
      }),
      /Unauthorized/,
    );
    await assert.rejects(
      f.platform.accept(f.agency, f.environment, token, {
        version: 1,
        siteId: 2,
        event: "content-changed",
      }),
      /Invalid/,
    );
  });
  test(`${driver}: rapid saves share a pending job and advance its generation`, async (t) => {
    const f = await fixture(t);
    const [first] = await f.platform.enqueue(f.agency, f.environment);
    const [second] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal(first, second);
    assert.equal((await f.repository.jobs(f.agency))[0].generation, 2);
  });
  test(`${driver}: superseded workers cannot commit after another save`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    f.platform.compiler.compile = async () => {
      await f.platform.enqueue(f.agency, f.environment);
      return { css: "body{}", metadata: {} };
    };
    assert.equal((await f.platform.run(id)).state, "superseded");
    assert.equal(f.counts().uploads, 0);
    assert.equal(
      (await f.repository.jobs(f.agency)).filter(
        (job) => job.status === "queued",
      ).length,
      1,
    );
  });
  test(
    `${driver}: a new save cancels stalled work before its deadline`,
    { timeout: 5000 },
    async (t) => {
      const f = await fixture(t, { leaseMs: 1000 });
      const started = Promise.withResolvers();
      const compile = f.platform.compiler.compile;
      f.platform.compiler.compile = (_input, _snapshot, { signal }) => {
        started.resolve(signal);
        return new Promise(() => {});
      };
      const [id] = await f.platform.enqueue(f.agency, f.environment);
      const running = f.platform.run(id);
      const signal = await started.promise;
      const [replacement] = await f.platform.enqueue(f.agency, f.environment);
      assert.equal((await running).state, "superseded");
      assert(signal.aborted);
      assert.equal(f.counts().uploads, 0);
      f.platform.compiler.compile = compile;
      assert.equal((await f.platform.run(replacement)).state, "succeeded");
      assert.equal(f.counts().commits, 1);
    },
  );
  test(`${driver}: a stalled compiler cannot block a second site or commit a late result`, async (t) => {
    const f = await fixture(t);
    const blocked = Promise.withResolvers();
    const compile = f.platform.compiler.compile;
    let signal;
    f.platform.compileTimeoutMs = 50;
    f.platform.compiler.compile = (_input, _snapshot, options) => {
      signal = options.signal;
      return blocked.promise;
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal((await f.platform.run(id)).state, "failed");
    assert.equal(signal.aborted, true);
    const job = await f.repository.job(f.agency, id);
    assert.match(job.error, /Compile CSS.*50 ms/);
    assert.equal(job.attempts, 1);
    const next = `${f.agency}-second`;
    await f.repository.addEnvironment(f.agency, {
      id: next,
      project: "demo",
      name: "second",
      siteId: 2,
      token,
      contentUrl: "https://example.test/second",
      frontendUrl: "https://example.test",
      storage: {
        driver: "local",
        root: f.directory,
        url: "http://localhost:4940",
      },
    });
    await f.platform.registerRelease(f.agency, next, artifact, [
      "https://example.test/notify",
    ]);
    f.platform.compiler.compile = compile;
    const [second] = await f.platform.enqueue(f.agency, next);
    assert.equal((await f.platform.run(second)).state, "succeeded");
    blocked.resolve({ css: ".late{}", metadata: {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.counts().commits, 1);
    assert.equal((await f.repository.job(f.agency, id)).manifest, null);
  });
  test(`${driver}: compiler slots are global, leases expire, and old owners lose authority`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    const old = await f.repository.claim(id);
    assert.equal(old.state, "claimed");
    assert.equal((await f.repository.claim(id)).state, "busy");
    f.advance(5001);
    const next = await f.repository.claim(id);
    assert.equal(next.state, "claimed");
    assert.notEqual(next.owner, old.owner);
    await assert.rejects(
      f.repository.assertCurrent(id, old.owner),
      SupersededError,
    );
    await f.repository.finish(old, "failed");
    await f.repository.assertCurrent(id, next.owner);
    await f.repository.finish(next, "succeeded");
  });
  test(`${driver}: notification retries resume after the committed manifest`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    f.platform.notify = async () => {
      throw Object.assign(new Error("Temporary frontend failure."), {
        retryable: true,
      });
    };
    await assert.rejects(f.platform.run(id), /Temporary frontend/);
    assert.ok((await f.repository.jobs(f.agency))[0].manifest);
    f.advance(3000);
    f.platform.notify = async () => {};
    assert.equal((await f.platform.run(id)).state, "succeeded");
    assert.equal(f.counts().compiles, 1);
    assert.equal(f.counts().uploads, 1);
    assert.equal(f.counts().commits, 1);
  });
  test(`${driver}: concurrent agencies share the configured compiler limit`, async (t) => {
    const f = await fixture(t);
    const other = `${f.agency}-other`;
    await f.repository.addAgency({ id: other, name: "Other agency" });
    await f.repository.addEnvironment(other, {
      id: other,
      project: "demo",
      name: "local",
      siteId: 1,
      contentUrl: "http://localhost:8080/other/content",
      frontendUrl: "http://localhost:4599",
      token,
      storage: {
        driver: "local",
        root: path.join(f.directory, "other-css"),
        url: "http://localhost:4940/api/assets",
      },
    });
    await f.platform.registerRelease(other, other, artifact, [
      "http://localhost:4599/api/crosswind",
    ]);
    const [first] = await f.platform.enqueue(f.agency, f.environment);
    const [second] = await f.platform.enqueue(other, other);
    const claims = await Promise.all([
      f.repository.claim(first),
      f.repository.claim(second),
    ]);
    assert.deepEqual(claims.map((c) => c.state).sort(), ["busy", "claimed"]);
    const winner = claims.find((c) => c.state === "claimed");
    await f.repository.finish(winner, "succeeded");
    const loser = await f.repository.claim(
      winner.job.id === first ? second : first,
    );
    assert.equal(loser.state, "claimed");
    await f.repository.finish(loser, "succeeded");
  });
  test(`${driver}: a heartbeat renews ownership and expired owners cannot renew`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    const claim = await f.repository.claim(id);
    f.advance(4000);
    await f.repository.renew(id, claim.owner);
    f.advance(4000);
    await f.repository.assertCurrent(id, claim.owner);
    assert.equal((await f.repository.claim(id)).state, "busy");
    f.advance(1001);
    await assert.rejects(f.repository.renew(id, claim.owner), SupersededError);
    const next = await f.repository.claim(id);
    assert.equal(next.state, "claimed");
    await assert.rejects(f.repository.renew(id, claim.owner), SupersededError);
    await f.repository.finish(next, "succeeded");
  });
  test(`${driver}: dispatch failure leaves durable work that a worker can recover`, async (t) => {
    const f = await fixture(t);
    f.platform.queue.dispatch = async () => {
      throw new Error("Queue unavailable.");
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal(
      (await f.repository.ready()).some((job) => job.id === id),
      true,
    );
    assert.equal((await f.platform.run(id)).state, "succeeded");
  });
  test(`${driver}: expired or superseded jobs cannot checkpoint or report success`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    const claim = await f.repository.claim(id);
    f.advance(5001);
    await assert.rejects(
      f.repository.finish(claim, "succeeded"),
      SupersededError,
    );
    await assert.rejects(
      f.repository.checkpoint(id, claim.owner, {}, []),
      SupersededError,
    );
    assert.equal((await f.repository.job(f.agency, id)).status, "running");
    const replacement = await f.repository.claim(id);
    await f.platform.enqueue(f.agency, f.environment);
    await assert.rejects(
      f.repository.finish(replacement, "succeeded"),
      SupersededError,
    );
    await f.repository.finish(replacement, "superseded");
  });
  test(`${driver}: create and reapply preserve an explicit disabled state`, async (t) => {
    const f = await fixture(t);
    const value = {
      id: `${f.agency}-staging`,
      project: "demo",
      name: "staging",
      siteId: 1,
      contentUrl: "https://example.test/catalog",
      frontendUrl: "https://example.test",
      token,
      storage: {
        driver: "local",
        root: f.directory,
        url: "https://assets.test",
      },
    };
    const save = (enabled) =>
      f.repository.saveEnvironment(f.agency, { ...value, enabled });
    assert.equal((await save(false)).enabled, 0);
    await f.platform.registerRelease(f.agency, value.id, artifact, [
      "https://example.test/api/crosswind",
    ]);
    assert.equal((await save(false)).enabled, 0);
    assert.equal(
      (await save()).enabled,
      0,
      "an omitted flag keeps the current setting",
    );
    await assert.rejects(f.platform.enqueue(f.agency, value.id), /disabled/);
    await assert.rejects(save("false"), /boolean/);
    assert.equal((await save(true)).enabled, 1);
    assert.equal((await f.platform.enqueue(f.agency, value.id)).length, 1);
  });
  test(`${driver}: disabled environments stop an already claimed compiler`, async (t) => {
    const f = await fixture(t);
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    const claim = await f.repository.claim(id);
    await f.database.query("UPDATE environments SET enabled=0 WHERE id=$1", [
      f.environment,
    ]);
    await assert.rejects(
      f.repository.assertCurrent(id, claim.owner),
      SupersededError,
    );
    await f.repository.finish(claim, "superseded");
  });
  test(`${driver}: explicit custom storage adapters require no repository changes`, async (t) => {
    const f = await fixture(t, { storageDrivers: ["local", "memory"] });
    await f.repository.configureStorage(f.agency, f.environment, {
      driver: "memory",
      url: "http://localhost:4940/api/assets",
    });
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal((await f.platform.run(id)).state, "succeeded");
    await assert.rejects(
      f.repository.configureStorage(f.agency, f.environment, {
        driver: "unregistered",
      }),
      /Invalid storage/,
    );
  });
  if (driver === "postgres")
    test("postgres: a stale claim cannot restart a job that finished while it waited", async (t) => {
      const f = await fixture(t, { slots: 2 });
      const [id] = await f.platform.enqueue(f.agency, f.environment);
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      const transaction = f.database.transaction.bind(f.database);
      let paused = false;
      f.database.transaction = (callback) =>
        transaction(async (db) =>
          callback({
            query: async (sql, values) => {
              const rows = await db.query(sql, values);
              if (!paused && sql === "SELECT * FROM jobs WHERE id=$1") {
                paused = true;
                entered.resolve();
                await release.promise;
              }
              return rows;
            },
          }),
        );
      const late = f.repository.claim(id);
      await entered.promise;
      try {
        const winner = await f.repository.claim(id);
        assert.equal(winner.state, "claimed");
        await f.repository.finish(winner, "succeeded");
      } finally {
        release.resolve();
      }
      assert.equal((await late).state, "busy");
      assert.equal((await f.repository.job(f.agency, id)).status, "succeeded");
    });
  test(`${driver}: releases are immutable and artifact integrity is checked`, async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      f.platform.registerRelease(
        f.agency,
        f.environment,
        { ...artifact, runtime: "changed" },
        ["http://localhost:4598/api/crosswind"],
      ),
      /immutable/,
    );
    const saved = await f.artifacts.put(artifact);
    await writeFile(path.join(f.directory, "packages", saved.key), "{}");
    await assert.rejects(f.artifacts.get(saved.key, saved.hash), /integrity/);
    await assert.rejects(f.artifacts.get("../escape", saved.hash), /Invalid/);
  });
  test(`${driver}: a new release waits for its deployment, then retires the old one`, async (t) => {
    const f = await fixture(t);
    let live = "r1";
    f.platform.notify = async (url, _token, manifest) => {
      if (manifest.release !== live)
        throw new ReleaseMismatchError(url, manifest.release);
    };
    const runReady = async () => {
      const states = {};
      const ready = new Set(
        (await f.repository.ready(10_000)).map((job) => job.id),
      );
      // Both jobs have the same timestamp. Exercise the r1-first ordering explicitly.
      const owned = await f.repository.jobs(f.agency);
      for (const { release, id } of owned.sort((a, b) =>
        a.release.localeCompare(b.release),
      )) {
        if (ready.has(id)) states[release] = (await f.platform.run(id)).state;
      }
      return states;
    };
    const active = async () =>
      (await f.repository.releases(f.agency))
        .filter((release) => release.active)
        .map((release) => release.release)
        .sort();
    const second = {
      ...artifact,
      release: "r2",
      css: "@tailwind utilities;/*2*/",
    };

    f.advance(1);
    const { release, jobs } = await f.platform.release(
      f.agency,
      f.environment,
      second,
    );
    assert.equal(release.created, true);
    assert.equal(jobs.length, 2);
    assert.deepEqual(await runReady(), { r1: "succeeded", r2: "waiting" });
    assert.deepEqual(await active(), ["r1", "r2"]);
    assert.match(
      (await f.repository.jobs(f.agency)).find((job) => job.status === "queued")
        .error,
      /Waiting for .* release r2/,
    );

    live = "r2";
    assert.deepEqual(await runReady(), {});
    f.advance(60_000);
    assert.deepEqual(await runReady(), { r2: "succeeded" });
    assert.deepEqual(await active(), ["r2"]);

    // Registering a retired release again is a rollback.
    const rollback = await f.platform.release(
      f.agency,
      f.environment,
      artifact,
    );
    assert.equal(rollback.release.reactivated, true);
    live = "r1";
    f.advance(1);
    // The frontend accepts r1 first, which supersedes r2's queued job.
    assert.deepEqual(await runReady(), { r1: "succeeded", r2: "done" });
    assert.deepEqual(await active(), ["r1"]);
  });
  test(`${driver}: expired deployment waits keep CSS ready but fail delivery`, async (t) => {
    const f = await fixture(t);
    f.platform.awaitDeploymentMs = 120_000;
    const first = "http://localhost:4598/api/crosswind";
    const second = "https://preview.test/crosswind";
    await f.repository.setReleaseFrontends(f.agency, f.environment, "r1", [
      second,
    ]);
    const calls = [];
    let deployed = false;
    f.platform.notify = async (url, _token, manifest) => {
      calls.push(url);
      if (url === second && !deployed)
        throw new ReleaseMismatchError(url, manifest.release);
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal((await f.platform.run(id)).state, "waiting");
    const ready = () => f.platform.readiness(f.agency, f.environment, "r1");
    assert.equal((await ready()).delivery.status, "pending");
    f.advance(130_000);
    assert.equal((await f.platform.run(id)).state, "failed");
    const job = await f.repository.job(f.agency, id);
    assert.equal(job.status, "failed");
    assert.ok(job.error.includes(second) && !job.error.includes(first));
    const status = await ready();
    assert.equal(status.ready, true);
    assert.deepEqual(status.delivery, {
      status: "failed",
      acknowledged: [first],
      outstanding: [second],
    });
    deployed = true;
    assert.deepEqual(await f.repository.retry(f.agency, id), [id]);
    assert.equal((await f.platform.run(id)).state, "succeeded");
    assert.equal((await ready()).delivery.status, "acknowledged");
    assert.deepEqual(calls, [first, second, second, second]);
    assert.equal(f.counts().uploads, 1);
    assert.equal(f.counts().commits, 1);
    assert.equal(f.counts().compiles, 1);
  });
  test(`${driver}: changed receivers and replaced manifests cannot claim delivery`, async (t) => {
    const f = await fixture(t);
    const second = "https://preview.test/crosswind";
    const calls = [];
    f.platform.notify = async (url) => {
      calls.push(url);
      await f.repository.setReleaseFrontends(f.agency, f.environment, "r1", [
        second,
      ]);
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    assert.equal((await f.platform.run(id)).state, "waiting");
    const ready = () => f.platform.readiness(f.agency, f.environment, "r1");
    assert.deepEqual((await ready()).delivery.outstanding, [second]);
    f.manifests.set("r1", { ...f.manifests.get("r1"), hash: "changed" });
    assert.equal((await f.platform.run(id)).state, "failed");
    assert.equal((await ready()).ready, false);
    assert.equal(calls.length, 1);
    assert.equal(f.counts().uploads, 1);
  });
  test(`${driver}: an asset-only release never claims a notification or retires another release`, async (t) => {
    const f = await fixture(t);
    f.advance(1);
    const urls = [];
    const second = { ...artifact, release: "r2" };
    await assert.rejects(
      f.platform.release(f.agency, f.environment, second, {
        frontendUrls: urls,
      }),
    );
    await f.platform.registerRelease(f.agency, f.environment, second, urls);
    for (const id of await f.platform.enqueue(f.agency, f.environment))
      await f.platform.run(id);
    const state = await f.platform.readiness(f.agency, f.environment, "r2");
    assert.equal(state.ready, true);
    assert.equal(state.delivery.status, "not_configured");
    assert.equal(f.counts().notifications, 1);
    assert.equal(
      (await f.repository.releases(f.agency)).filter((r) => r.active).length,
      2,
    );
  });
  test(`${driver}: an unavailable receiver does not hold up others and cannot retry after a newer edit`, async (t) => {
    const f = await fixture(t);
    const second = "https://preview.test/crosswind";
    await f.repository.setReleaseFrontends(f.agency, f.environment, "r1", [
      second,
    ]);
    f.platform.notify = async (url) => {
      if (url !== second)
        throw Object.assign(new Error("Temporary frontend failure."), {
          retryable: true,
        });
    };
    const [id] = await f.platform.enqueue(f.agency, f.environment);
    for (let attempt = 1; attempt < 5; attempt++) {
      await assert.rejects(f.platform.run(id), /Temporary frontend/);
      f.advance(120_000);
    }
    assert.equal((await f.platform.run(id)).state, "failed");
    assert.deepEqual((await f.repository.job(f.agency, id)).notifications, [
      second,
    ]);
    await f.platform.enqueue(f.agency, f.environment);
    await assert.rejects(f.repository.retry(f.agency, id), /current/);
    assert.equal(f.counts().compiles, 1);
  });
}

test("compiler uses only selected catalog entries plus CMS classes", async () => {
  const result = await new TrustedNodeCompiler({ trusted: true }).compile(
    artifact,
    snapshot,
  );
  assert.match(result.css, /display:flex/);
  assert.match(result.css, /padding:37px/);
  assert.match(result.css, /text-red-500/);
  assert.doesNotMatch(result.css, /bg-pink-500/);
  assert.deepEqual(result.metadata.selectedEntries, ["shell", "used"]);
  assert.throws(() => new TrustedNodeCompiler(), /explicitly/);
});
test("the host compiles in a worker thread with the same result", async () => {
  const threaded = await new ThreadCompiler().compile(artifact, snapshot);
  const inline = await new TrustedNodeCompiler({ trusted: true }).compile(
    artifact,
    snapshot,
  );
  assert.equal(threaded.css, inline.css);
  await assert.rejects(
    new ThreadCompiler().compile(
      { ...artifact, compiler: { tailwind: "0.0.0" } },
      snapshot,
    ),
    /version mismatch/,
  );
  const controller = new AbortController();
  controller.abort(new Error("lease lost"));
  await assert.rejects(
    new ThreadCompiler().compile(artifact, snapshot, {
      signal: controller.signal,
    }),
    /lease lost/,
  );
});
test("operator sessions reject tampering and expiration", () => {
  const value = sessionToken({
    agency: "example-agency",
    secret: token,
    now: 1000,
  });
  assert.equal(readSession(value, token, 1001).agency, "example-agency");
  assert.equal(readSession(value + "x", token, 1001), null);
  assert.equal(readSession(value, token, 40_000_000), null);
});
test("portable release identities are stable and include routing and shell inputs", () => {
  const release = compilerRelease(artifact);
  assert.equal(
    release,
    compilerRelease(
      Object.fromEntries(
        Object.entries({ ...artifact, release: "ignored" }).reverse(),
      ),
    ),
  );
  assert.notEqual(release, compilerRelease({ ...artifact, mappings: {} }));
  assert.notEqual(release, compilerRelease({ ...artifact, baseEntries: [] }));
  assert.notEqual(
    release,
    compilerRelease({ ...artifact, runtime: "changed" }),
  );
});

test("compiler packages reject malformed catalogs before storage or execution", () => {
  for (const change of [
    { css: undefined },
    { mappings: [] },
    { baseEntries: ["missing"] },
    { baselineBytes: -1 },
    { catalog: { entries: { shell: { candidates: [false] } } } },
  ])
    assert.throws(
      () => validatePackage({ ...artifact, ...change }),
      /compiler package/,
    );
});

test("operator checks fill free slots without waiting on the slowest manifest", async () => {
  const releases = Array.from({ length: 6 }, (_, id) => ({
    id: String(id),
    environment_id: "production",
    release: "r" + id,
  }));
  const jobs = releases.map(({ id, release }) => ({
    is_current: 1,
    release_id: id,
    manifest: {
      site: "demo",
      release,
      hash: "a".repeat(64),
      bytes: 100,
      cssUrl: "https://cdn.example.com/style.css",
      contentRevision: "v2",
    },
  }));
  const gates = releases.map(() => Promise.withResolvers());
  let lookups = 0;
  const reads = [];
  const platform = new Platform({
    repository: {
      async environment() {
        lookups++;
        return { project: "demo" };
      },
    },
    manifests: () => ({
      async read(release) {
        reads.push(release);
        const index = Number(release.slice(1));
        await gates[index].promise;
        return jobs[index].manifest;
      },
    }),
  });
  const checks = platform.publicationStates("agency", releases, jobs);
  try {
    await new Promise(setImmediate);
    assert.deepEqual(reads, ["r0", "r1", "r2", "r3"]);
    gates[2].resolve();
    await new Promise(setImmediate);
    assert.deepEqual(reads, ["r0", "r1", "r2", "r3", "r4"]);
  } finally {
    for (const gate of gates) gate.resolve();
  }
  assert.deepEqual(
    await checks,
    releases.map(({ release }) => ({
      environment: "production",
      release,
      state: "ready",
    })),
  );
  assert.equal(lookups, 1);
});
